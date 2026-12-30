import assert from 'node:assert/strict';
import { expectReturned } from './helpers/expect-rejection.ts';
import { expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { validateSourceWritePreflight } from '../src/orchestration/source-preflight.ts';
import type { MastraLedgerItem } from '../src/orchestration/persistent-session-handoff.ts';
import { sourcePreparationJournalEvidence } from '../src/orchestration/observed-receipt-evidence.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import {
  type PreflightFixture,
  clone,
  setProperty,
  type FixtureJsonRecord,
  record,
  observationRecords,
  workOf,
  fixture,
  replacePreparationRecord,
  assertNoAttemptMarker,
  correctivePlanningFixture,
} from './helpers/source-preflight-fixture.ts';

function assertDeniedBeforeReservation(value: PreflightFixture, reason: RegExp) {
  assert.throws(() => validateSourceWritePreflight(value.input), reason);
  assertNoAttemptMarker(value);
}

test('fully bound current preflight passes before Host attempt reservation', () => {
  const value = fixture();
  const [first] = value.input.preparations;
  assert.ok(first);
  const bytes = first.bytes;
  let reads = 0;
  Object.defineProperty(first, 'bytes', { get: () => (reads++ === 0 ? bytes : Buffer.from('{}')) });
  const result = expectReturned(() => validateSourceWritePreflight(value.input));
  expect(reads).toBe(1);
  expect(result).toHaveLength(5);
  assert.equal(
    result.every((reference) => workOf(value).lifecycle.references.includes(reference)),
    true,
  );
  assertNoAttemptMarker(value);
});

test('pending Host request preview remains valid when another assignment has prior history', () => {
  const value = fixture(),
    work = workOf(value);

  setProperty(work.execution, 'assignment_attempts', [
    {
      assignment_id: '1'.repeat(64),
      attempt_id: '2'.repeat(64),
      previous_attempt_id: null,
      request_digest: '3'.repeat(64),
      stage_id: 'another-stage',
      assignment_index: 0,
      correction_generation: 0,
      correction_authorization: null,
      lease: { ticket_id: 'prior-ticket', thread_id: 'prior-thread', generation: 1 },
      status: 'completed',
      result: { status: 'accepted' },
      result_digest: '4'.repeat(64),
      reconciliation: null,
    },
  ]);
  const workVersion = value.input.hostSnapshot.workVersion;
  assert.ok(workVersion, 'fixture Host snapshot contains the Work version');
  setProperty(work, 'revision', work.revision + 1);
  setProperty(value.input.hostSnapshot, 'workVersion', {
    revision: work.revision,
    digest: canonicalJsonDigest(work),
  });
  const before = structuredClone(value.input.hostSnapshot);
  assert.equal(expectReturned(() => validateSourceWritePreflight(value.input)).length, 5);
  assert.deepEqual(value.input.hostSnapshot, before);
});

test('repeated preparation inputs cannot replace omitted current artifacts', () => {
  const value = fixture();
  assert.equal(expectReturned(() => validateSourceWritePreflight(value.input)).length, 5);
  const plan = value.input.preparations.find((item) => item.reference.kind === 'source_plan');
  assert.ok(plan);
  value.input.preparations = value.input.preparations.map(() => plan);
  assertDeniedBeforeReservation(value, /duplicate kinds/);
});

test('corrective preflight binds the engine run to its unchanged Host base run before reservation', () => {
  const value = fixture({ corrective: true });
  assert.notEqual(value.input.journal.state.run_id, workOf(value).execution.run_id);
  assert.equal(expectReturned(() => validateSourceWritePreflight(value.input)).length, 5);
  assertNoAttemptMarker(value);
});

test('corrective preflight uses authenticated original planning observations without reissuing them', () => {
  const value = correctivePlanningFixture();
  assert.equal(value.input.journal.state.completed.length, 0);
  assert.equal(expectReturned(() => validateSourceWritePreflight(value.input)).length, 5);
  assertNoAttemptMarker(value);
});

test('corrective preflight rejects foreign planning lineage and ambiguous base observations', () => {
  for (const [key, invalid] of [
    ['workspace_id', 'foreign-workspace'],
    ['work_id', 'foreign-work'],
    ['attempt', 2],
    ['run_id', 'foreign-base'],
    ['schema', 'ForeignJournal/v1'],
    ['corrective_execution', { schema: 'ForeignExecution/v1' }],
  ] as const) {
    const value = correctivePlanningFixture();
    const planning = record(value.input.planningJournal, 'planning journal');
    setProperty(planning, key, invalid);
    assertDeniedBeforeReservation(value, /planning journal/);
  }

  const ordinary = fixture();
  setProperty(ordinary.input, 'planningJournal', clone(ordinary.input.journal.state));
  assertDeniedBeforeReservation(ordinary, /planning journal/);

  for (const change of [
    (item: MastraLedgerItem) => setProperty(item.observation!, 'status', 'reported_failed'),
    (item: MastraLedgerItem) => setProperty(item.request, 'config_digest', 'foreign-config'),
    (item: MastraLedgerItem) => setProperty(item.request, 'run_id', 'foreign-run'),
    (item: MastraLedgerItem) => setProperty(item.observation!, 'summary', undefined),
  ]) {
    const ambiguous = correctivePlanningFixture();
    const planning = ambiguous.input.planningJournal;
    assert.ok(planning);
    const duplicate = clone(planning.completed[0]!.items[0]!);
    change(duplicate);
    setProperty(planning, 'items', [duplicate]);
    assertDeniedBeforeReservation(ambiguous, /journal observation that is not current/);
  }
});

test('planning observation evidence independently binds identity, status, source and canonical summary', () => {
  for (const change of [
    (item: MastraLedgerItem) => setProperty(item.observation!, 'summary', 'unbound changed summary'),
    (item: MastraLedgerItem) => setProperty(item.observation!, 'status', 'reported_failed'),
    (item: MastraLedgerItem) => setProperty(item.observation!, 'issue_id', 'foreign-issue'),
    (item: MastraLedgerItem) => setProperty(item.observation!, 'action_id', '0'.repeat(64)),
    (item: MastraLedgerItem) => setProperty(item.request, 'action_id', '0'.repeat(64)),
    (item: MastraLedgerItem) => setProperty(item.request, 'run_id', 'foreign-run'),
    (item: MastraLedgerItem) => setProperty(item.request, 'workflow_id', 'foreign-workflow'),
    (item: MastraLedgerItem) => setProperty(item.request, 'config_digest', 'foreign-config'),
    (item: MastraLedgerItem) => setProperty(item.request, 'scope_digest', 'foreign-source'),
  ]) {
    const value = correctivePlanningFixture();
    assert.ok(value.input.planningJournal);
    change(value.input.planningJournal.completed[0]!.items[0]!);
    assertDeniedBeforeReservation(value, /journal observation that is not current/);
  }
});

test.each(['before', 'after'] as const)(
  'evidence selects the validated item with a digest-invalid twin %s it',
  (order) => {
    const value = correctivePlanningFixture();
    const planning = value.input.planningJournal;
    assert.ok(planning);
    const base = planning.completed[0]!.items[0]!;
    assert.ok(base.observation);
    const invalid = clone(base);
    setProperty(invalid.observation!, 'summary', 'unbound changed summary');
    assert.notEqual(canonicalJsonDigest(invalid.observation!.summary), base.observation.output_digest);
    setProperty(planning.completed[0]!, 'items', order === 'before' ? [invalid, base] : [base, invalid]);
    const evidence = sourcePreparationJournalEvidence(value.input.journal, workOf(value), planning);
    const reference = `artifact://session-observation/${planning.run_id}/${base.request.action_id}/${base.observation.output_digest}`;
    assert.equal(evidence.get(reference), base);
    assert.equal(expectReturned(() => validateSourceWritePreflight(value.input)).length, 5);
    assertNoAttemptMarker(value);
  },
);

test('evidence uniqueness is per run and ignores structurally mismatched duplicates', () => {
  const value = correctivePlanningFixture();
  const planning = value.input.planningJournal;
  assert.ok(planning);
  const base = planning.completed[0]!.items[0]!;
  assert.ok(base.observation);
  const current = clone(base);
  setProperty(current.request, 'run_id', value.input.journal.state.run_id);
  setProperty(current.request, 'corrective_execution', value.input.journal.state.corrective_execution);
  setProperty(value.input.journal.state, 'items', [current]);
  setProperty(value.input.journal.version, 'digest', canonicalJsonDigest(value.input.journal.state));
  const evidence = sourcePreparationJournalEvidence(value.input.journal, workOf(value), planning);

  for (const runId of [planning.run_id, value.input.journal.state.run_id]) {
    assert.ok(
      evidence.has(
        `artifact://session-observation/${runId}/${base.request.action_id}/${base.observation.output_digest}`,
      ),
    );
  }

  for (const change of [
    (item: MastraLedgerItem) => setProperty(item.observation!, 'action_id', '0'.repeat(64)),
    (item: MastraLedgerItem) => setProperty(item.observation!, 'issue_id', 'foreign-issue'),
    (item: MastraLedgerItem) => {
      setProperty(item.request, 'action_id', '0'.repeat(64));
      setProperty(item.observation!, 'action_id', '0'.repeat(64));
      setProperty(item.observation!, 'summary', undefined);
    },
  ]) {
    const unrelated = clone(base);
    change(unrelated);
    setProperty(planning, 'items', [unrelated]);
    assert.equal(expectReturned(() => validateSourceWritePreflight(value.input)).length, 5);
    assertNoAttemptMarker(value);
  }
});

test('corrective preflight denies engine, base, generation and schema drift before reservation', () => {
  for (const [key, invalid] of [
    ['engine_run_id', '44444444-4444-4444-8444-444444444444'],
    ['base_run_id', 'foreign-base-run'],
    ['correction_generation', 2],
    ['correction_generation', 0],
    ['schema', 'ForeignExecution/v1'],
  ] as const) {
    const value = fixture({ corrective: true });
    const execution = value.input.journal.state.corrective_execution;
    assert.ok(execution);
    setProperty(execution, key, invalid);
    setProperty(value.input.journal.version, 'digest', canonicalJsonDigest(value.input.journal.state));
    assertDeniedBeforeReservation(value, /same-thread journal/);
  }

  const missing = fixture({ corrective: true });
  setProperty(missing.input.journal.state, 'corrective_execution', null);
  setProperty(missing.input.journal.version, 'digest', canonicalJsonDigest(missing.input.journal.state));
  assertDeniedBeforeReservation(missing, /same-thread journal/);
});

test('route without a current Source plan is denied before Host attempt reservation', () => {
  const value = fixture({ withPreparations: false });
  assertDeniedBeforeReservation(value, /current source plan/);
});

test('current project selection resolves the configured project_id and rejects foreign projects', () => {
  const current = fixture();
  assert.equal(expectReturned(() => validateSourceWritePreflight(current.input)).length, 5);
  assertNoAttemptMarker(current);

  const foreign = fixture({ configuredProjectId: 'foreign-agent' });
  assertDeniedBeforeReservation(foreign, /current trusted configuration/);
});

test('missing, stale, or foreign current plan fails before Host attempt reservation', () => {
  const missing = fixture();
  missing.input.preparations = missing.input.preparations.filter((item) => item.reference.kind !== 'source_plan');
  assertDeniedBeforeReservation(missing, /preparation artifacts do not match/);

  const stale = fixture();
  replacePreparationRecord(stale, 'source_plan', (record) => {
    setProperty(record, 'scope_id', 'stale-scope');
  });
  assertDeniedBeforeReservation(stale, /lifecycle preparation is stale/);

  const foreign = fixture();
  replacePreparationRecord(foreign, 'source_plan', (record) => {
    setProperty(record, 'work_id', 'foreign-work');
  });
  assertDeniedBeforeReservation(foreign, /lifecycle preparation is stale/);
});

test('stale implementation policy and unconfigured Source writer fail before Host attempt reservation', () => {
  const stalePolicy = fixture();
  replacePreparationRecord(stalePolicy, 'implementation_policy', (record) => {
    setProperty(record, 'config_digest', '0'.repeat(64));
  });
  assertDeniedBeforeReservation(stalePolicy, /lifecycle preparation is stale/);

  const deniedPolicy = fixture({ writerCanWrite: false });
  assertDeniedBeforeReservation(deniedPolicy, /configured Source-writing assignment/);
});

test('stale runtime configuration and session journal versions fail before Host attempt reservation', () => {
  const staleConfig = fixture();
  setProperty(staleConfig.input.config, 'config_revision', 2);
  assertDeniedBeforeReservation(staleConfig, /current trusted configuration/);

  const staleJournal = fixture();
  setProperty(staleJournal.input.journal.state, 'step_id', 'changed-after-read');
  assertDeniedBeforeReservation(staleJournal, /same-thread journal is stale/);
});

test('a digest-invalid twin cannot supply configured reviewer attribution', () => {
  const value = fixture({ highRisk: true });

  const reviewer = value.input.journal.state.completed
    .flatMap((wave) => wave.items)
    .find((item) => item.request.role === 'security-prewriter');

  assert.ok(reviewer);
  const invalid = clone(reviewer);
  setProperty(reviewer.request, 'role', 'source-planner');
  setProperty(invalid.observation!, 'summary', 'unbound reviewer attribution');
  assert.notEqual(canonicalJsonDigest(invalid.observation!.summary), invalid.observation!.output_digest);
  setProperty(value.input.journal.state, 'items', [invalid]);
  setProperty(value.input.journal.version, 'digest', canonicalJsonDigest(value.input.journal.state));
  assertDeniedBeforeReservation(value, /configured reviewer observation/);
});

test.each(['high', 'migration', 'security', 'data_loss', 'lifecycle'])(
  'preflight requires security evidence for isolated risk %s',
  (risk) => {
    const options =
      risk === 'lifecycle' ? { lifecycleRisk: 'high' as const, taskRiskFlags: [] } : { taskRiskFlags: [risk] };

    const approved = fixture({ ...options, includeSecurityObservation: true });
    assert.equal(expectReturned(() => validateSourceWritePreflight(approved.input)).length, 5);
    assertNoAttemptMarker(approved);

    const missing = fixture({ ...options, includeSecurityObservation: false });
    assertDeniedBeforeReservation(missing, /prewriter security observation/);
  },
);

test('high-risk preflight accepts only the configured prewriter reviewer observation in the current journal', () => {
  const value = fixture({ highRisk: true });
  assert.equal(expectReturned(() => validateSourceWritePreflight(value.input)).length, 5);
  assertNoAttemptMarker(value);

  const postwriteOnly = fixture({ highRisk: true, reviewerLocation: 'postwrite' });
  assertDeniedBeforeReservation(postwriteOnly, /configured reviewer observation/);

  const missing = fixture({ highRisk: true });
  replacePreparationRecord(missing, 'implementation_policy', (record) => {
    const observations = observationRecords(record.observations);
    setProperty(
      record,
      'observations',
      observations.filter((item) => item.mechanic !== 'prewriter_security_gate'),
    );
  });
  assertDeniedBeforeReservation(missing, /prewriter security observation/);

  const writerEvidence = fixture({ highRisk: true });
  replacePreparationRecord(writerEvidence, 'implementation_policy', (record) => {
    const observations = observationRecords(record.observations);
    const security = observations.find((item) => item.mechanic === 'prewriter_security_gate');
    assert.ok(security, 'security observation exists');
    setProperty(security, 'evidence_ref', writerEvidence.writerEvidenceRef);

    const evidenceRefs = observations.map((item) => {
      const evidenceRef: unknown = item.evidence_ref;

      if (!isStringValue(evidenceRef)) throw new Error('Preparation evidence reference must be a string.');

      return evidenceRef;
    });

    setProperty(record, 'evidence_refs', [...new Set(evidenceRefs)]);
  });
  assertDeniedBeforeReservation(writerEvidence, /configured reviewer observation/);

  const staleReviewer = fixture({ highRisk: true });

  const reviewerItem = staleReviewer.input.journal.state.completed
    .flatMap((wave) => wave.items)
    .find((item) => item.request.role === 'security-prewriter');

  assert.ok(reviewerItem, 'current journal includes the configured security prewriter');
  setProperty(reviewerItem.request, 'scope_digest', 'old-source-revision');
  setProperty(staleReviewer.input.journal.version, 'digest', canonicalJsonDigest(staleReviewer.input.journal.state));
  assertDeniedBeforeReservation(staleReviewer, /journal observation that is not current/);

  const unconfigured = fixture({ highRisk: true, reviewerConfigured: false });
  assertDeniedBeforeReservation(unconfigured, /configured reviewer observation/);
});

test('Cedar mismatch, invalid Edictum gate, expired local receipt, stale packet, and foreign lease fail before marker', () => {
  const cedar = fixture();
  cedar.input.authorization = { ...cedar.input.authorization, decision: 'deny' };
  assertDeniedBeforeReservation(cedar, /Cedar authorization/);

  const edictumDenied = fixture();
  edictumDenied.input.edictumEvaluation = { ...edictumDenied.input.edictumEvaluation, action: 'block' };
  assertDeniedBeforeReservation(edictumDenied, /configured Edictum runtime.write evaluation/);

  const syntheticAllow = fixture();
  syntheticAllow.input.edictumEvaluation = { ...syntheticAllow.input.edictumEvaluation, action: 'allow' };
  assertDeniedBeforeReservation(syntheticAllow, /configured Edictum runtime.write evaluation/);

  const edictumForeignOperation = fixture();
  edictumForeignOperation.input.edictumOperation = {
    ...edictumForeignOperation.input.edictumOperation,
    operation_hash: '0'.repeat(64),
  };
  assertDeniedBeforeReservation(edictumForeignOperation, /configured Edictum runtime.write evaluation/);

  const expired = fixture();
  assert.ok(expired.input.hostApproval, 'valid fixture has a Host-local approval');
  expired.input.hostApproval = {
    ...expired.input.hostApproval,
    receipt: {
      ...expired.input.hostApproval.receipt,
      expires_at: new Date(Date.now() - 1000).toISOString(),
    },
  };
  assertDeniedBeforeReservation(expired, /Host-local permission receipt/);

  const foreignHostRequest = fixture();
  assert.ok(foreignHostRequest.input.hostApproval, 'valid fixture has a Host-local approval');
  foreignHostRequest.input.hostApproval = {
    ...foreignHostRequest.input.hostApproval,
    request: { ...foreignHostRequest.input.request, stage_id: 'foreign-stage' },
  };
  assertDeniedBeforeReservation(foreignHostRequest, /Host-local permission receipt/);

  const stalePacket = fixture();
  stalePacket.input.taskPacket = { ...stalePacket.input.taskPacket, digest: '0'.repeat(64) };
  assertDeniedBeforeReservation(stalePacket, /development task packet/);

  const foreignLease = fixture();
  foreignLease.input.request = {
    ...foreignLease.input.request,
    lease: { ...foreignLease.input.request.lease, thread_id: 'other-thread' },
  };
  assertDeniedBeforeReservation(foreignLease, /pending Host request differs/);

  const wrongHostPrincipal = fixture();
  wrongHostPrincipal.input.hostApprovalPrincipal = 'other-host-principal';
  assertDeniedBeforeReservation(wrongHostPrincipal, /Host-local permission receipt/);

  const wrongWrappedPrincipal = fixture();
  assert.ok(wrongWrappedPrincipal.input.hostApproval, 'valid fixture has a Host-local approval');
  wrongWrappedPrincipal.input.hostApproval = {
    ...wrongWrappedPrincipal.input.hostApproval,
    principal: 'other-host-principal',
  };
  assertDeniedBeforeReservation(wrongWrappedPrincipal, /Host-local permission receipt/);
});

test('preparation set rejections keep their exact error texts', () => {
  const rejected = (message: string, change: (value: PreflightFixture) => void) => {
    const value = fixture();
    change(value);
    assert.throws(() => validateSourceWritePreflight(value.input), { message: 'source write preflight: ' + message });
    assertNoAttemptMarker(value);
  };

  const changedPlan = (change: (record: FixtureJsonRecord) => void) => (value: PreflightFixture) => {
    replacePreparationRecord(value, 'source_plan', change);
  };

  rejected('preparation artifacts do not match current applicable lifecycle references', (value) => {
    value.input.preparations = value.input.preparations.slice(1);
  });
  rejected('preparation reference is not current or its bytes changed', (value) => {
    const [first] = value.input.preparations;
    assert.ok(first);
    setProperty(first, 'bytes', Buffer.from('{}'));
  });
  rejected('preparation reference is not current or its bytes changed', (value) => {
    const [first] = value.input.preparations;
    assert.ok(first);
    const original = first.reference;
    const foreign = { ...original, path: '.agent/preparations/foreign.json' };
    let reads = 0;
    Object.defineProperty(first, 'reference', { get: () => (reads++ === 0 ? foreign : original) });
  });
  rejected(
    'lifecycle preparation record does not match LifecyclePreparationObservation/v1',
    changedPlan((record) => setProperty(record, 'schema', 'foreign')),
  );
  rejected(
    'lifecycle preparation is stale, foreign, or has a GAP',
    changedPlan((record) => setProperty(record, 'attempt', 99)),
  );
  rejected(
    'preparation observation is missing its evidence reference',
    changedPlan((record) => setProperty(record, 'evidence_refs', ['artifact://unrelated/evidence'])),
  );
  rejected(
    'required lifecycle preparation observations are missing: source_plan',
    changedPlan((record) => {
      assert.ok(Array.isArray(record.observations));
      setProperty(record, 'observations', record.observations.slice(1));
    }),
  );
  rejected(
    'preparation cites a journal observation that is not current',
    changedPlan((record) => {
      assert.ok(Array.isArray(record.evidence_refs));
      const refs: readonly unknown[] = record.evidence_refs;
      setProperty(record, 'evidence_refs', [
        ...refs,
        `artifact://session-observation/foreign/${'0'.repeat(64)}/${'0'.repeat(64)}`,
      ]);
    }),
  );
});
