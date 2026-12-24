import assert from 'node:assert/strict';
import { expectReturned } from './helpers/expect-rejection.ts';
import { test } from 'bun:test';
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

test('fully bound current preflight passes before Host attempt reservation', () => {
  const value = fixture();
  const result = expectReturned(() => validateSourceWritePreflight(value.input));
  assert.equal(result.length, 5);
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
  assert.throws(() => validateSourceWritePreflight(value.input), /duplicate kinds/);
  assertNoAttemptMarker(value);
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
    assert.throws(() => validateSourceWritePreflight(value.input), /planning journal/);
    assertNoAttemptMarker(value);
  }

  const ordinary = fixture();
  setProperty(ordinary.input, 'planningJournal', clone(ordinary.input.journal.state));
  assert.throws(() => validateSourceWritePreflight(ordinary.input), /planning journal/);
  assertNoAttemptMarker(ordinary);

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
    assert.throws(() => validateSourceWritePreflight(ambiguous.input), /journal observation that is not current/);
    assertNoAttemptMarker(ambiguous);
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
    assert.throws(() => validateSourceWritePreflight(value.input), /journal observation that is not current/);
    assertNoAttemptMarker(value);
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
    assert.throws(() => validateSourceWritePreflight(value.input), /same-thread journal/);
    assertNoAttemptMarker(value);
  }

  const missing = fixture({ corrective: true });
  setProperty(missing.input.journal.state, 'corrective_execution', null);
  setProperty(missing.input.journal.version, 'digest', canonicalJsonDigest(missing.input.journal.state));
  assert.throws(() => validateSourceWritePreflight(missing.input), /same-thread journal/);
  assertNoAttemptMarker(missing);
});

test('route without a current Source plan is denied before Host attempt reservation', () => {
  const value = fixture({ withPreparations: false });
  assert.throws(() => validateSourceWritePreflight(value.input), /current source plan/);
  assertNoAttemptMarker(value);
});

test('current project selection resolves the configured project_id and rejects foreign projects', () => {
  const current = fixture();
  assert.equal(expectReturned(() => validateSourceWritePreflight(current.input)).length, 5);
  assertNoAttemptMarker(current);

  const foreign = fixture({ configuredProjectId: 'foreign-agent' });
  assert.throws(() => validateSourceWritePreflight(foreign.input), /current trusted configuration/);
  assertNoAttemptMarker(foreign);
});

test('missing, stale, or foreign current plan fails before Host attempt reservation', () => {
  const missing = fixture();
  missing.input.preparations = missing.input.preparations.filter((item) => item.reference.kind !== 'source_plan');
  assert.throws(() => validateSourceWritePreflight(missing.input), /preparation artifacts do not match/);
  assertNoAttemptMarker(missing);

  const stale = fixture();
  replacePreparationRecord(stale, 'source_plan', (record) => {
    setProperty(record, 'scope_id', 'stale-scope');
  });
  assert.throws(() => validateSourceWritePreflight(stale.input), /lifecycle preparation is stale/);
  assertNoAttemptMarker(stale);

  const foreign = fixture();
  replacePreparationRecord(foreign, 'source_plan', (record) => {
    setProperty(record, 'work_id', 'foreign-work');
  });
  assert.throws(() => validateSourceWritePreflight(foreign.input), /lifecycle preparation is stale/);
  assertNoAttemptMarker(foreign);
});

test('stale implementation policy and unconfigured Source writer fail before Host attempt reservation', () => {
  const stalePolicy = fixture();
  replacePreparationRecord(stalePolicy, 'implementation_policy', (record) => {
    setProperty(record, 'config_digest', '0'.repeat(64));
  });
  assert.throws(() => validateSourceWritePreflight(stalePolicy.input), /lifecycle preparation is stale/);
  assertNoAttemptMarker(stalePolicy);

  const deniedPolicy = fixture({ writerCanWrite: false });
  assert.throws(() => validateSourceWritePreflight(deniedPolicy.input), /configured Source-writing assignment/);
  assertNoAttemptMarker(deniedPolicy);
});

test('stale runtime configuration and session journal versions fail before Host attempt reservation', () => {
  const staleConfig = fixture();
  setProperty(staleConfig.input.config, 'config_revision', 2);
  assert.throws(() => validateSourceWritePreflight(staleConfig.input), /current trusted configuration/);
  assertNoAttemptMarker(staleConfig);

  const staleJournal = fixture();
  setProperty(staleJournal.input.journal.state, 'step_id', 'changed-after-read');
  assert.throws(() => validateSourceWritePreflight(staleJournal.input), /same-thread journal is stale/);
  assertNoAttemptMarker(staleJournal);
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
  assert.throws(() => validateSourceWritePreflight(value.input), /configured reviewer observation/);
  assertNoAttemptMarker(value);
});

test('high-risk preflight accepts only the configured prewriter reviewer observation in the current journal', () => {
  const value = fixture({ highRisk: true });
  assert.equal(expectReturned(() => validateSourceWritePreflight(value.input)).length, 5);
  assertNoAttemptMarker(value);

  const packetHigh = fixture({ lifecycleRisk: 'low', taskRiskFlags: ['high'] });
  assert.equal(expectReturned(() => validateSourceWritePreflight(packetHigh.input)).length, 5);
  assertNoAttemptMarker(packetHigh);

  const packetHighWithoutSecurity = fixture({
    lifecycleRisk: 'low',
    taskRiskFlags: ['high'],
    includeSecurityObservation: false,
  });

  assert.throws(() => validateSourceWritePreflight(packetHighWithoutSecurity.input), /prewriter security observation/);
  assertNoAttemptMarker(packetHighWithoutSecurity);

  const postwriteOnly = fixture({ highRisk: true, reviewerLocation: 'postwrite' });
  assert.throws(() => validateSourceWritePreflight(postwriteOnly.input), /configured reviewer observation/);
  assertNoAttemptMarker(postwriteOnly);

  const missing = fixture({ highRisk: true });
  replacePreparationRecord(missing, 'implementation_policy', (record) => {
    const observations = observationRecords(record.observations);
    setProperty(
      record,
      'observations',
      observations.filter((item) => item.mechanic !== 'prewriter_security_gate'),
    );
  });
  assert.throws(() => validateSourceWritePreflight(missing.input), /prewriter security observation/);
  assertNoAttemptMarker(missing);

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
  assert.throws(() => validateSourceWritePreflight(writerEvidence.input), /configured reviewer observation/);
  assertNoAttemptMarker(writerEvidence);

  const staleReviewer = fixture({ highRisk: true });

  const reviewerItem = staleReviewer.input.journal.state.completed
    .flatMap((wave) => wave.items)
    .find((item) => item.request.role === 'security-prewriter');

  assert.ok(reviewerItem, 'current journal includes the configured security prewriter');
  setProperty(reviewerItem.request, 'scope_digest', 'old-source-revision');
  setProperty(staleReviewer.input.journal.version, 'digest', canonicalJsonDigest(staleReviewer.input.journal.state));
  assert.throws(() => validateSourceWritePreflight(staleReviewer.input), /journal observation that is not current/);
  assertNoAttemptMarker(staleReviewer);

  const unconfigured = fixture({ highRisk: true, reviewerConfigured: false });
  assert.throws(() => validateSourceWritePreflight(unconfigured.input), /configured reviewer observation/);
  assertNoAttemptMarker(unconfigured);
});

test('Cedar mismatch, invalid Edictum gate, expired local receipt, stale packet, and foreign lease fail before marker', () => {
  const cedar = fixture();
  cedar.input.authorization = { ...cedar.input.authorization, decision: 'deny' };
  assert.throws(() => validateSourceWritePreflight(cedar.input), /Cedar authorization/);
  assertNoAttemptMarker(cedar);

  const edictumDenied = fixture();
  edictumDenied.input.edictumEvaluation = { ...edictumDenied.input.edictumEvaluation, action: 'block' };
  assert.throws(() => validateSourceWritePreflight(edictumDenied.input), /configured Edictum runtime.write evaluation/);
  assertNoAttemptMarker(edictumDenied);

  const syntheticAllow = fixture();
  syntheticAllow.input.edictumEvaluation = { ...syntheticAllow.input.edictumEvaluation, action: 'allow' };
  assert.throws(
    () => validateSourceWritePreflight(syntheticAllow.input),
    /configured Edictum runtime.write evaluation/,
  );
  assertNoAttemptMarker(syntheticAllow);

  const edictumForeignOperation = fixture();
  edictumForeignOperation.input.edictumOperation = {
    ...edictumForeignOperation.input.edictumOperation,
    operation_hash: '0'.repeat(64),
  };
  assert.throws(
    () => validateSourceWritePreflight(edictumForeignOperation.input),
    /configured Edictum runtime.write evaluation/,
  );
  assertNoAttemptMarker(edictumForeignOperation);

  const expired = fixture();
  assert.ok(expired.input.hostApproval, 'valid fixture has a Host-local approval');
  expired.input.hostApproval = {
    ...expired.input.hostApproval,
    receipt: {
      ...expired.input.hostApproval.receipt,
      expires_at: new Date(Date.now() - 1000).toISOString(),
    },
  };
  assert.throws(() => validateSourceWritePreflight(expired.input), /Host-local permission receipt/);
  assertNoAttemptMarker(expired);

  const foreignHostRequest = fixture();
  assert.ok(foreignHostRequest.input.hostApproval, 'valid fixture has a Host-local approval');
  foreignHostRequest.input.hostApproval = {
    ...foreignHostRequest.input.hostApproval,
    request: { ...foreignHostRequest.input.request, stage_id: 'foreign-stage' },
  };
  assert.throws(() => validateSourceWritePreflight(foreignHostRequest.input), /Host-local permission receipt/);
  assertNoAttemptMarker(foreignHostRequest);

  const stalePacket = fixture();
  stalePacket.input.taskPacket = { ...stalePacket.input.taskPacket, digest: '0'.repeat(64) };
  assert.throws(() => validateSourceWritePreflight(stalePacket.input), /development task packet/);
  assertNoAttemptMarker(stalePacket);

  const foreignLease = fixture();
  foreignLease.input.request = {
    ...foreignLease.input.request,
    lease: { ...foreignLease.input.request.lease, thread_id: 'other-thread' },
  };
  assert.throws(() => validateSourceWritePreflight(foreignLease.input), /pending Host request differs/);
  assertNoAttemptMarker(foreignLease);

  const wrongHostPrincipal = fixture();
  wrongHostPrincipal.input.hostApprovalPrincipal = 'other-host-principal';
  assert.throws(() => validateSourceWritePreflight(wrongHostPrincipal.input), /Host-local permission receipt/);
  assertNoAttemptMarker(wrongHostPrincipal);

  const wrongWrappedPrincipal = fixture();
  assert.ok(wrongWrappedPrincipal.input.hostApproval, 'valid fixture has a Host-local approval');
  wrongWrappedPrincipal.input.hostApproval = {
    ...wrongWrappedPrincipal.input.hostApproval,
    principal: 'other-host-principal',
  };
  assert.throws(() => validateSourceWritePreflight(wrongWrappedPrincipal.input), /Host-local permission receipt/);
  assertNoAttemptMarker(wrongWrappedPrincipal);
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
