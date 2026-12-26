import { describe, expect, test } from 'bun:test';
import {
  LifecycleStateError,
  transitionLifecycleState,
  validateLifecycleAggregate,
  validateLifecycleProgress,
  validateLifecycleReferencePreservation,
  type LifecycleArtifactReference,
} from '../../src/lifecycle/lifecycle-state.ts';
import { expectReturned } from '../helpers/expect-rejection.ts';

import {
  type MutableReference,
  type MutableWork,
  initialWork,
  reference,
  hash,
  clone,
  samePhase,
  nextRevision,
} from '../helpers/lifecycle-state-fixture.ts';
import { withClearFixture, fullLifecycle } from '../helpers/lifecycle-state-clear.ts';
import { correctionCycles } from '../helpers/lifecycle-state-correction.ts';
import { phaseRequirements, singletonEvidence, scopeSnapshots } from '../helpers/lifecycle-state-phases.ts';
import {
  malformedBindings,
  progressDrift,
  traceAdmission,
  prematureSeal,
} from '../helpers/lifecycle-state-validation.ts';

function expectStateError(run: () => void, message: string) {
  let failure: unknown;

  try {
    run();
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(LifecycleStateError);

  if (!(failure instanceof LifecycleStateError)) throw new Error('Illegal transition was not rejected');
  expect(failure.code).toBe('GAP-LIFECYCLE-STATE-001');
  expect(failure.message).toBe(message);
}

test('rejects unsafe and aliased values in every public lifecycle scope path list', () => {
  const fields = ['allowed_paths', 'fingerprint_paths', 'implementation_paths', 'documentation_paths'] as const;

  for (const field of fields) {
    const unsafe = initialWork();
    const original = unsafe.lifecycle.scope[field];
    unsafe.lifecycle.scope[field] = [...original, '../outside.ts'];
    expect(() => validateLifecycleAggregate(unsafe)).toThrow(`${field.replaceAll('_', ' ')} contains an unsafe path`);

    const aliased = initialWork();
    const base = aliased.lifecycle.scope[field];
    aliased.lifecycle.scope[field] =
      field === 'documentation_paths' ? ['docs/Guide.md', 'docs/guide.md'] : [...base, 'SRC/task.ts'];
    expect(() => validateLifecycleAggregate(aliased)).toThrow(
      `${field.replaceAll('_', ' ')} contains aliases or duplicates`,
    );
  }
});

describe('current WorkState/v1 lifecycle aggregate', () => {
  test('executes the full lifecycle through current typed evidence bindings', () =>
    withClearFixture(5_000, fullLifecycle));
  test('phase transitions require current references and a seal for the current execution revision', phaseRequirements);
  test('rejects skipped phases, stale bindings and duplicate reviewer identity', () => {
    const work = initialWork();
    const documented = clone(work);
    documented.lifecycle.scope.allowed_paths.push('docs/task.md');
    documented.lifecycle.scope.documentation_paths.push('docs/task.md');
    documented.binding.allowed_resources.push('file:docs/task.md');
    expectReturned(() => validateLifecycleAggregate(documented));
    documented.lifecycle.scope.documentation_paths.push('docs/outside.md');
    expect(() => validateLifecycleAggregate(documented)).toThrow('lifecycle scoped path is outside allowed paths');
    const predecessor = clone(work);
    const historicalScope = reference(predecessor, 'implementation_scope', 'historical-scope');
    predecessor.lifecycle.references.push(historicalScope);
    const continued = clone(predecessor);
    continued.binding.work_source_revision = 'source-2';
    continued.lifecycle.source_revision = 'source-2';
    expectReturned(() => validateLifecycleAggregate(continued, [historicalScope]));

    const unsupportedHistorical = {
      ...reference(continued, 'decision', 'unsupported-history'),
      source_revision: 'source-1',
    };

    const forgedContinuation = clone(continued);
    forgedContinuation.lifecycle.references.push(unsupportedHistorical);
    expect(() => validateLifecycleAggregate(forgedContinuation, [historicalScope, unsupportedHistorical])).toThrow(
      'lifecycle artifact authority binding differs from current work',
    );

    expectStateError(() => transitionLifecycleState(work, 'PLAN', 'Skip trace.'), 'illegal lifecycle transition');
    const stale = clone(work);
    stale.lifecycle.config_binding.config_digest = hash('f');
    expect(() => validateLifecycleAggregate(stale)).toThrow('configuration binding');
    const aliased = clone(work);
    aliased.lifecycle.scope.allowed_paths.push('SRC/task.ts');
    expect(() => validateLifecycleAggregate(aliased)).toThrow('aliases or duplicates');
    const emptyAcceptance = clone(work);
    emptyAcceptance.lifecycle.references.push({ ...reference(work, 'decision', 'empty-ac'), ac_ids: [] });
    expect(() => validateLifecycleAggregate(emptyAcceptance)).toThrow('acceptance binding');
    expect(() =>
      samePhase(work, (next) => next.lifecycle.references.push(reference(next, 'decision', 'early-decision'))),
    ).toThrow('cannot be admitted during INTAKE');
  }, 30_000);

  test('rejects unanchored artifact digest and schema values', () => {
    const digestCases = [hash('d') + 'x', 'x' + hash('d')];

    for (const [index, sha256] of digestCases.entries()) {
      const work = initialWork();
      work.lifecycle.references.push(reference(work, 'decision', `bad-digest-${index}`, { sha256 }));
      expect(() => validateLifecycleAggregate(work)).toThrow('lifecycle artifact digest invalid');
    }

    const schemaCases = ['Evidence/v1x', '!Evidence/v1'];

    for (const [index, artifact_schema] of schemaCases.entries()) {
      const work = initialWork();
      work.lifecycle.references.push(reference(work, 'decision', `bad-schema-${index}`, { artifact_schema }));
      expect(() => validateLifecycleAggregate(work)).toThrow('lifecycle artifact schema must be current v1');
    }

    const validPrefixedSchema = initialWork();
    validPrefixedSchema.lifecycle.references.push(
      reference(validPrefixedSchema, 'decision', 'valid-prefixed-schema', { artifact_schema: 'xEvidence/v1' }),
    );
    expectReturned(() => validateLifecycleAggregate(validPrefixedSchema));
  });

  test('rejects malformed reference metadata before phase requirements', () => {
    const cases: readonly [Partial<MutableReference>, string][] = [
      [{ record_id: '' }, 'lifecycle record id missing'],
      [{ record_id: '  ' }, 'lifecycle record id missing'],
      [{ path: '../outside.json' }, 'lifecycle artifact path unsafe'],
      [{ ac_ids: [] }, 'lifecycle artifact acceptance binding exceeds current work'],
      [{ ac_ids: ['AC-1', 'AC-OTHER'] }, 'lifecycle artifact acceptance binding exceeds current work'],
      [{ generation: 0 }, 'lifecycle artifact generation invalid'],
      [{ implementation_fingerprint: 'not-a-digest' }, 'lifecycle artifact fingerprint invalid'],
      [{ principal: '' }, 'lifecycle artifact principal invalid'],
      [{ principal: ' reviewer ' }, 'lifecycle artifact principal invalid'],
    ];

    for (const [fields, message] of cases) {
      const work = initialWork();
      work.lifecycle.references.push(reference(work, 'decision', 'metadata', fields));
      expect(() => validateLifecycleAggregate(work)).toThrow(message);
    }

    const wrongSchema = initialWork();
    const wrongSchemaReference = reference(wrongSchema, 'decision', 'schema');
    Object.assign(wrongSchemaReference, { schema: 'LifecycleArtifactReference/v2' });
    wrongSchema.lifecycle.references.push(wrongSchemaReference);
    expect(() => validateLifecycleAggregate(wrongSchema)).toThrow('lifecycle reference schema invalid');

    const retired = initialWork();

    for (const kind of [
      'execution_approval',
      'correction_authorization',
      'documentation_validation',
      'documentation_clear',
      'validation_receipt',
      'test_receipt',
      'review_receipt',
      'reverse_validation',
    ] as const)
      retired.lifecycle.references.push(
        reference(retired, kind, `retired-${kind}`, {
          disposition: 'retired',
          decision: 'rejected',
        }),
      );
    expectReturned(() => validateLifecycleAggregate(retired));
  });

  test('requires exact preserved admission history and current scope authority', () => {
    const predecessor = initialWork();

    const history = [
      reference(predecessor, 'implementation_scope', 'history-scope'),
      reference(predecessor, 'acceptance_manifest', 'history-acceptance'),
      reference(predecessor, 'execution_approval', 'history-approval', { decision: 'approved' }),
    ];

    const continueWithHistory = (): MutableWork => {
      const continued = clone(predecessor);
      continued.binding.work_source_revision = 'source-2';
      continued.lifecycle.source_revision = 'source-2';
      continued.lifecycle.references.push(...history);

      return continued;
    };

    const continued = continueWithHistory();
    expectReturned(() => validateLifecycleAggregate(continued, history));

    const foreign = {
      ...reference(predecessor, 'implementation_scope', 'foreign-scope'),
      scope_id: 'foreign-scope',
    };

    continued.lifecycle.references.push(foreign);
    expect(() => validateLifecycleAggregate(continued, [...history, foreign])).toThrow(
      'lifecycle artifact authority binding differs from current work',
    );

    const admit = (work: MutableWork, ...references: MutableReference[]): MutableWork => {
      const next = nextRevision(work);
      next.lifecycle.references.push(...references);
      expectReturned(() => validateLifecycleProgress(work, next, undefined, history));

      return next;
    };

    const trace = expectReturned(() =>
      transitionLifecycleState(continueWithHistory(), 'TRACE', 'Trace the rebound source.', undefined, history),
    );

    const traced = admit(trace, reference(trace, 'source_plan', 'rebound-source-plan'));

    const plan = expectReturned(() =>
      transitionLifecycleState(traced, 'PLAN', 'Bind current execution evidence.', undefined, history),
    );

    const readyWithoutCurrentApproval = admit(
      plan,
      reference(plan, 'platform_knowledge', 'rebound-knowledge'),
      reference(plan, 'implementation_policy', 'rebound-policy'),
      reference(plan, 'change_impact_pre', 'rebound-impact-pre'),
      reference(plan, 'documentation_validation', 'rebound-docs', { decision: 'pass' }),
    );

    const execute = (work: MutableWork) =>
      transitionLifecycleState(work, 'EXECUTE', 'Execute with current authority.', undefined, history);

    expectStateError(() => execute(readyWithoutCurrentApproval), 'current execution_approval reference required');

    const readyWithCurrentApproval = admit(
      readyWithoutCurrentApproval,
      reference(plan, 'execution_approval', 'rebound-approval', { decision: 'approved' }),
    );

    const executed = expectReturned(() => execute(readyWithCurrentApproval));
    expect(executed.lifecycle.phase).toBe('EXECUTE');
  });

  test.each([
    ['rejects malformed aggregate bindings, seal and assurance metadata', malformedBindings],
    ['rejects same-phase authority and assurance drift and untyped transition output', progressDrift],
    ['admits a source plan only during TRACE progress', traceAdmission],
    ['rejects creating a lifecycle seal during same-phase PLAN progress', prematureSeal],
  ] as const)('%s', (_title, check) => check());
  test('normalizes transition actions and rejects blank actions', () => {
    const next = expectReturned(() => transitionLifecycleState(initialWork(), 'TRACE', '  Trace the scope.  '));
    expect(next).not.toBeNull();
    expect(next).toBeTypeOf('object');
    expect(next.lifecycle.next_action).toBe('Trace the scope.');

    for (const action of ['', ' \t\n '])
      expect(() => transitionLifecycleState(initialWork(), 'TRACE', action)).toThrow('next lifecycle action missing');
  });

  test('rejects duplicate current singleton evidence by kind', singletonEvidence);
  test('preserves reference identity and permits only exact current feedback consumption', () => {
    const feedback = reference(initialWork(), 'feedback_consumption', 'feedback');
    const consumed = { ...feedback, disposition: 'consumed' as const };
    expectReturned(() => validateLifecycleReferencePreservation([feedback], [consumed]));
    expect(feedback.disposition).toBe('current');
    expectReturned(() => validateLifecycleReferencePreservation([feedback], [clone(feedback)]));
    expect(() => validateLifecycleReferencePreservation([feedback], [])).toThrow(
      'lifecycle references are append-only',
    );
    expect(() => validateLifecycleReferencePreservation([], [feedback, clone(feedback)])).toThrow(
      'duplicate lifecycle reference identity',
    );

    const invalidPairs: readonly (readonly [LifecycleArtifactReference, LifecycleArtifactReference])[] = [
      [
        { ...feedback, kind: 'decision' },
        { ...consumed, kind: 'decision' },
      ],
      [{ ...feedback, disposition: 'retired' }, consumed],
      [feedback, { ...feedback, disposition: 'retired' }],
      [feedback, { ...consumed, sha256: hash('e') }],
    ];

    for (const [before, after] of invalidPairs)
      expect(() => validateLifecycleReferencePreservation([before], [after])).toThrow(
        'lifecycle reference replacement or invalidation requires a typed operation',
      );
  });

  test('admits scope snapshots in every declared lifecycle phase', scopeSnapshots);
  test(
    'correction retires stale assurance and delivery evidence in one typed transition',
    () => withClearFixture(30_000, correctionCycles),
    30_000,
  );
});

describe('writer correction EXECUTE to EXECUTE transition (A2b)', () => {
  function executeWork(): MutableWork {
    const work = initialWork();
    work.lifecycle.phase = 'EXECUTE';
    work.lifecycle.references = [
      reference(work, 'source_plan', 'plan'),
      reference(work, 'acceptance_manifest', 'acceptance'),
      reference(work, 'implementation_scope', 'scope'),
      reference(work, 'execution_approval', 'approval', { decision: 'approved' }),
      reference(work, 'platform_knowledge', 'platform'),
      reference(work, 'implementation_policy', 'policy'),
      reference(work, 'change_impact_pre', 'impact-pre'),
      reference(work, 'documentation_validation', 'doc-validation', { decision: 'pass' }),
    ];
    expectReturned(() => validateLifecycleAggregate(work));

    return work;
  }

  // Built by direct construction: admission of the triple is gated on the
  // dedicated authorization path, so the shared samePhase validator (which
  // passes no writer-correction allowance) must not admit it.
  function writerMiddle(base: MutableWork, generation = 1): MutableWork {
    const middle = nextRevision(base);
    middle.lifecycle.references.push(
      reference(base, 'correction_authorization', 'correction_authorization-' + generation, { decision: 'approved' }),
      reference(base, 'recovery', 'recovery-' + generation, { decision: 'fail' }),
      reference(base, 'feedback_consumption', 'feedback_consumption-' + generation, { decision: 'accepted' }),
    );

    return middle;
  }

  test('typed writer transition increments correction count without a review-generation bump', () => {
    const base = executeWork();

    const middle = writerMiddle(base);

    const corrected = expectReturned(() => transitionLifecycleState(middle, 'EXECUTE', 'Apply the writer correction.'));
    expect(corrected.lifecycle.phase).toBe('EXECUTE');
    expect(corrected.lifecycle.assurance.correction_count).toBe(1);
    expect(corrected.lifecycle.assurance.review_generation).toBe(base.lifecycle.assurance.review_generation);
    expect(corrected.lifecycle.seal).toBeNull();
    expect(
      corrected.lifecycle.references.find((item) => item.record_id === 'correction_authorization-1')?.disposition,
    ).toBe('retired');
    expect(
      corrected.lifecycle.references.find((item) => item.record_id === 'feedback_consumption-1')?.disposition,
    ).toBe('consumed');
    expect(corrected.lifecycle.references.find((item) => item.record_id === 'recovery-1')?.disposition).toBe('current');
    expectReturned(() => validateLifecycleProgress(middle, corrected, undefined, [], { allowWriterCorrection: true }));
  });

  test('ordinary same-phase EXECUTE update cannot increment the correction count or retire authority', () => {
    const base = executeWork();
    const bumped = nextRevision(base);
    bumped.lifecycle.assurance.correction_count = 1;
    expect(() => validateLifecycleProgress(base, bumped)).toThrow(
      'writer correction transition requires the dedicated Host authorization path',
    );
    expect(() => transitionLifecycleState(base, 'EXECUTE', 'Unguarded same-phase transition.')).toThrow();
  });

  test('typed writer transition from the PLAN frontier increments count in place', () => {
    const base = initialWork();
    base.lifecycle.phase = 'PLAN';
    base.lifecycle.references = [
      reference(base, 'source_plan', 'plan'),
      reference(base, 'acceptance_manifest', 'acceptance'),
      reference(base, 'implementation_scope', 'scope'),
      reference(base, 'execution_approval', 'approval', { decision: 'approved' }),
    ];
    expectReturned(() => validateLifecycleAggregate(base));

    const middle = writerMiddle(base);

    const corrected = expectReturned(() => transitionLifecycleState(middle, 'PLAN', 'Apply the writer correction.'));
    expect(corrected.lifecycle.phase).toBe('PLAN');
    expect(corrected.lifecycle.assurance.correction_count).toBe(1);
    expect(corrected.lifecycle.assurance.review_generation).toBe(0);
    expect(corrected.lifecycle.seal).toBeNull();
    expectReturned(() => validateLifecycleProgress(middle, corrected, undefined, [], { allowWriterCorrection: true }));
    expect(() => transitionLifecycleState(base, 'PLAN', 'Unguarded same-phase PLAN transition.')).toThrow();
  });

  test('writer transition requires the exact next-generation current references', () => {
    const base = executeWork();
    const middle = writerMiddle(base, 2);
    expect(() => validateLifecycleProgress(base, middle)).toThrow(
      'EXECUTE correction references must be the exact next-generation writer-correction set',
    );
    expect(() => transitionLifecycleState(middle, 'EXECUTE', 'Wrong-generation writer correction.')).toThrow();
  });

  test('writer correction admission and increment require the dedicated authorization path', () => {
    const base = executeWork();

    const middle = writerMiddle(base);

    // Reference admission without the dedicated-path flag denies; with it passes.
    expect(() => validateLifecycleProgress(base, middle)).toThrow(
      'writer correction references require the dedicated Host authorization path',
    );
    expectReturned(() => validateLifecycleProgress(base, middle, undefined, [], { allowWriterCorrection: true }));

    // The in-phase increment likewise denies without the flag.
    const corrected = expectReturned(() => transitionLifecycleState(middle, 'EXECUTE', 'Apply the writer correction.'));
    expect(() => validateLifecycleProgress(middle, corrected)).toThrow(
      'writer correction transition requires the dedicated Host authorization path',
    );
    expectReturned(() => validateLifecycleProgress(middle, corrected, undefined, [], { allowWriterCorrection: true }));
  });
});
