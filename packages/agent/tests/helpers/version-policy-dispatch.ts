import assert from 'node:assert/strict';
import {
  classifyReleaseDispositionCensus,
  joinReleaseDispatchIntents,
  normalizeLegacyReleaseDispatchIntent,
} from '../../../../tooling/agent/release-local.ts';

import { deliveryRequest } from './version-policy-fixtures.ts';

export function checkDisposition() {
  const successfulRun = {
    kind: 'ACTUAL_PROVIDER_OBSERVATION',
    status: 'completed',
    conclusion: 'success',
    run_id: '100',
    run_attempt: 1,
    head_sha: '1'.repeat(40),
    repository_id: 1,
    workflow_id: 2,
  };

  const success = {
    request_id: 'a'.repeat(64),
    source_commit: '1'.repeat(40),
    references: ['request-a.json'],
    no_issue: false,
    runs: [successfulRun],
  };

  const noIssue = {
    request_id: 'b'.repeat(64),
    source_commit: null,
    references: ['request-b.json'],
    no_issue: true,
    runs: [],
  };

  const actual = {
    operation_id: 'local-old',
    version: '0.1.2',
    observed_at: '2026-10-07T09:00:00.000Z',
    requests: [success, noIssue],
  };

  const input = {
    operation_id: actual.operation_id,
    version: actual.version,
    request_ids: [success.request_id, noIssue.request_id],
    actual_census: actual,
  };

  const accepted = classifyReleaseDispositionCensus(input);
  assert.equal(accepted.status, 'eligible');
  assert.equal(accepted.terminal_success_count, 1);
  assert.equal(accepted.terminal_failure_count, 0);
  assert.equal(accepted.no_issue_count, 1);

  assert.equal(
    classifyReleaseDispositionCensus({ ...input, request_ids: [...input.request_ids, 'c'.repeat(64)] }).status,
    'blocked',
  );

  for (const altered of [
    { ...success, runs: [{ ...successfulRun, status: 'in_progress' }] },
    { ...success, source_commit: '2'.repeat(40) },
  ]) {
    assert.equal(
      classifyReleaseDispositionCensus({ ...input, actual_census: { ...actual, requests: [altered, noIssue] } }).status,
      'blocked',
    );
  }
}

function observedRun(head_sha: string, run_id: string, created_at = '2026-10-07T09:00:00Z', conclusion = 'success') {
  return {
    run_id,
    head_sha,
    created_at,
    conclusion,
    kind: 'ACTUAL_PROVIDER_OBSERVATION',
    status: 'completed',
    run_attempt: 1,
    repository_id: 1,
    workflow_id: 2,
  };
}

export function checkUnique() {
  const issued = {
    reference_path: 'dispatch-a.json',
    request_id: 'a'.repeat(64),
    source_commit: '1'.repeat(40),
    repository_id: 1,
    workflow_id: 2,
    issued_at: '2026-10-07T09:00:00.400Z',
    prior_run_ids: ['90'],
    known_run_id: null,
  };

  const run = observedRun(issued.source_commit, '100');

  const joined = joinReleaseDispatchIntents({
    request_id: issued.request_id,
    issued_intents: [issued],
    runs: [run],
    observed_at: '2026-10-07T09:02:00Z',
  });

  assert.equal(joined.status, 'eligible');
  assert.deepEqual(joined.assignments, [
    {
      reference_path: issued.reference_path,
      run_id: '100',
      source_commit: issued.source_commit,
      repository_id: 1,
      workflow_id: 2,
    },
  ]);
  assert.deepEqual(joined.unmatched_intent_paths, []);
}

export function checkPrior() {
  const first = {
    reference_path: 'dispatch-old.json',
    request_id: 'b'.repeat(64),
    source_commit: '1'.repeat(40),
    repository_id: 1,
    workflow_id: 2,
    issued_at: '2026-10-07T09:00:00Z',
    prior_run_ids: ['100'],
    known_run_id: null,
  };

  const second = {
    ...first,
    reference_path: 'dispatch-new.json',
    source_commit: '2'.repeat(40),
    issued_at: '2026-10-07T09:01:00Z',
    prior_run_ids: [],
  };

  const run = observedRun(second.source_commit, '101', second.issued_at, 'failure');

  const joined = joinReleaseDispatchIntents({
    request_id: first.request_id,
    issued_intents: [first, second],
    runs: [run],
    observed_at: '2026-10-07T09:03:00Z',
  });

  assert.equal(joined.status, 'eligible');
  assert.deepEqual(joined.unmatched_intent_paths, ['dispatch-old.json']);
  const assignment = joined.assignments[0];
  assert.ok(assignment);
  assert.equal(assignment.reference_path, 'dispatch-new.json');
  assert.equal(
    joinReleaseDispatchIntents({
      request_id: first.request_id,
      issued_intents: [first],
      runs: [{ ...run, run_id: '100', head_sha: first.source_commit, created_at: '2026-10-07T08:59:59Z' }],
      observed_at: '2026-10-07T09:03:00Z',
    }).status,
    'blocked',
  );
}

export function checkDuplicate() {
  const intent = {
    reference_path: 'dispatch-a.json',
    request_id: 'c'.repeat(64),
    source_commit: '3'.repeat(40),
    repository_id: 1,
    workflow_id: 2,
    issued_at: '2026-10-07T09:00:00Z',
    prior_run_ids: [],
    known_run_id: null,
  };

  const joined = joinReleaseDispatchIntents({
    request_id: intent.request_id,
    issued_intents: [intent, { ...intent, reference_path: 'dispatch-b.json' }],

    runs: [observedRun(intent.source_commit, '200')],
    observed_at: '2026-10-07T09:02:00Z',
  });

  assert.equal(joined.status, 'blocked');

  const nearIntent = {
    ...intent,
    reference_path: 'dispatch-near.json',
    issued_at: '2026-10-07T09:00:04Z',
  };

  const nearRun = observedRun(intent.source_commit, '201', nearIntent.issued_at);
  assert.equal(
    joinReleaseDispatchIntents({
      request_id: intent.request_id,
      issued_intents: [intent, nearIntent],
      runs: [nearRun],
      observed_at: '2026-10-07T09:02:00Z',
    }).status,
    'blocked',
  );
}

function legacyDispatch() {
  const request = deliveryRequest('local-legacy-release', '0.1.2');
  const sourceCommit = 'b'.repeat(40);

  const value = {
    status: 'issued-once-no-automatic-retry',
    observed_at: '2026-10-07T09:00:00.500Z',
    workflow_id: 2,
    dispatch: {
      inputs: {
        request: JSON.stringify(request, null, 2) + '\n',
        source_commit: sourceCommit,
      },
    },
    earlier_run_ids: [90],
  };

  const profileReference = {
    request,
    profile: {
      issuer: 'github-actions',
      repository_id: 'vida-agent',
      project_ids: ['agent'],
      target: 'bun-windows-x64',
      required_checks: ['native-build'],
      github: {
        repository: 'pomazanbohdan/vida-stack-lite',
        repository_id: 1,
        source_commit: sourceCommit,
        workflow_id: 2,
      },
    },
  };

  return { request, sourceCommit, value, profileReference };
}

export function checkLegacy() {
  const { request, sourceCommit, value, profileReference } = legacyDispatch();
  const input = { request, reference_path: 'legacy-dispatch.json', value, related_profiles: [profileReference] };
  const normalized = normalizeLegacyReleaseDispatchIntent(input);
  assert.deepEqual(normalized, {
    reference_path: 'legacy-dispatch.json',
    request_id: request.request_id,
    source_commit: sourceCommit,
    repository_id: 1,
    workflow_id: 2,
    issued_at: '2026-10-07T09:00:00.500Z',
    prior_run_ids: ['90'],
    known_run_id: null,
  });

  for (const field of ['previous_failed_run', 'prior_failed_run']) {
    const normalizedPrior = normalizeLegacyReleaseDispatchIntent({
      ...input,
      value: { ...value, earlier_run_ids: undefined, [field]: 90 },
    });

    assert.deepEqual(normalizedPrior.prior_run_ids, ['90']);
  }

  const approvedPolicyReference = {
    request,
    policy: { ...profileReference.profile, purpose: 'formation-only' },
  };

  const normalizedPolicy = normalizeLegacyReleaseDispatchIntent({
    ...input,
    value: { ...value, earlier_run_ids: undefined, prior_failed_run: 90 },
    related_profiles: [approvedPolicyReference],
  });

  assert.deepEqual(normalizedPolicy.prior_run_ids, ['90']);

  assert.throws(
    () =>
      normalizeLegacyReleaseDispatchIntent({
        ...input,
        related_profiles: [{ request, policy: profileReference.profile }],
      }),
    /one retained matching source profile/,
  );
  assert.throws(
    () => normalizeLegacyReleaseDispatchIntent({ ...input, value: { ...value, previous_failed_run: 90 } }),
    /conflicting prior run fields/,
  );
  assert.throws(
    () => normalizeLegacyReleaseDispatchIntent({ ...input, related_profiles: [] }),
    /one retained matching source profile/,
  );
}
