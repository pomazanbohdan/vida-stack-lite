import { expect } from 'bun:test';
import {
  transitionLifecycleState,
  validateLifecycleAggregate,
  validateLifecycleProgress,
} from '../../src/lifecycle/lifecycle-state.ts';
import { expectReturned } from './expect-rejection.ts';
import {
  type MutableWork,
  initialWork,
  clone,
  advance,
  traced,
  planned,
  seal,
  hash,
  nextRevision,
  reference,
} from './lifecycle-state-fixture.ts';

export function malformedBindings() {
  const cases: readonly [(work: MutableWork) => void, string][] = [
    [(work) => Object.assign(work.lifecycle, { schema: 'LifecycleState/v2' }), 'lifecycle schema invalid'],
    [
      (work) => Object.assign(work.lifecycle, { revision: work.lifecycle.revision + 1 }),
      'lifecycle revision differs from work revision',
    ],
    [(work) => Object.assign(work.lifecycle, { phase: 'DONE' }), 'lifecycle phase invalid'],
    [(work) => Object.assign(work.lifecycle, { source_revision: 'other' }), 'lifecycle source binding invalid'],
    [(work) => Object.assign(work.lifecycle, { next_action: '  ' }), 'lifecycle next action missing'],
    [(work) => Object.assign(work.lifecycle.scope, { scope_id: 'other' }), 'lifecycle scope binding invalid'],
  ];

  for (const [mutate, message] of cases) {
    const work = initialWork();
    mutate(work);
    expect(() => validateLifecycleAggregate(work)).toThrow(message);
  }

  for (const key of ['config_digest', 'schema_digest', 'runtime_code_digest'] as const) {
    const work = initialWork();
    work.lifecycle.config_binding[key] = hash('f');
    expect(() => validateLifecycleAggregate(work)).toThrow(
      'lifecycle configuration binding differs from work authority',
    );
  }

  for (const key of ['review_generation', 'correction_count', 'review_failure_count'] as const) {
    const work = initialWork();
    work.lifecycle.assurance[key] = -1;
    expect(() => validateLifecycleAggregate(work)).toThrow(key.replaceAll('_', ' ') + ' invalid');
  }

  const nonCanonical = initialWork();
  Object.assign(nonCanonical.lifecycle, { next_action: undefined });
  expect(() => validateLifecycleAggregate(nonCanonical)).toThrow('non-canonical JSON value at $.lifecycle.next_action');

  const trace = traced(initialWork(), 'seal-', 'Trace the accepted scope.', 'implementation-scope');
  const plan = planned(trace, 'seal-', 'Authorize the accepted plan.');
  const sealed = seal(advance(plan, 'EXECUTE', 'Implement the approved scope.'), 'seal-', 'implementation-result');
  expectReturned(() => validateLifecycleAggregate(sealed));

  for (const [change, message] of [
    [{ sealed_revision: sealed.revision + 1 }, 'lifecycle seal revision invalid'],
    [{ sealed_at: 'not-a-date' }, 'lifecycle seal timestamp invalid'],
    [{ implementation_fingerprint: 'bad' }, 'lifecycle seal fingerprint invalid'],
  ] as const) {
    const work = clone(sealed);

    if (!work.lifecycle.seal) throw new Error('Missing seal');
    Object.assign(work.lifecycle.seal, change);
    expect(() => validateLifecycleAggregate(work)).toThrow(message);
  }
}

export function progressDrift() {
  const cases: readonly [(work: MutableWork) => void, string][] = [
    [
      (work) => Object.assign(work.lifecycle, { route: 'R2' }),
      'lifecycle authority changed; explicit reconcile or rebind required',
    ],
    [
      (work) => Object.assign(work.lifecycle.assurance, { epoch: 'other' }),
      'assurance epoch changes only through explicit reconcile',
    ],
    [
      (work) => Object.assign(work.lifecycle.assurance, { correction_count: 1 }),
      'correction count changes only through a correction transition',
    ],
    [
      (work) => Object.assign(work.lifecycle.assurance, { review_generation: 1 }),
      'review generation requires a new review packet during verification',
    ],
    [(work) => Object.assign(work.lifecycle.assurance, { review_generation: 2 }), 'assurance counters cannot regress'],
    [
      (work) => Object.assign(work.lifecycle.assurance, { review_failure_count: 2 }),
      'assurance counters cannot regress',
    ],
    [
      (work) => Object.assign(work.lifecycle.assurance, { delivery_cycle_id: 'premature' }),
      'delivery cycle can only open once during verification',
    ],
  ];

  for (const [mutate, message] of cases) {
    const before = initialWork();
    const after = nextRevision(before);
    mutate(after);
    expect(() => validateLifecycleProgress(before, after)).toThrow(message);
  }

  const prior = initialWork();
  const updated = nextRevision(prior);
  updated.lifecycle.assurance.review_failure_count++;
  expectReturned(() => validateLifecycleProgress(prior, updated));
  expect(updated.revision).toBe(prior.revision + 1);
  expect(updated.lifecycle.revision).toBe(prior.lifecycle.revision + 1);

  for (const key of ['review_generation', 'correction_count', 'epoch', 'delivery_cycle_id'] as const) {
    expect(updated.lifecycle.assurance[key]).toBe(prior.lifecycle.assurance[key]);
  }

  expect(updated.lifecycle.assurance.review_failure_count).toBe(prior.lifecycle.assurance.review_failure_count + 1);

  for (const field of ['review_generation', 'review_failure_count'] as const) {
    const before = initialWork();
    before.lifecycle.assurance[field] = 1;
    const after = nextRevision(before);
    after.lifecycle.assurance[field] = 0;
    expect(() => validateLifecycleProgress(before, after)).toThrow('assurance counters cannot regress');
  }

  const before = initialWork();
  const after = clone(expectReturned(() => transitionLifecycleState(before, 'TRACE', 'Trace.')));
  after.lifecycle.assurance.epoch = 'untyped-epoch';
  expect(() => validateLifecycleProgress(before, after)).toThrow('lifecycle transition contains an untyped mutation');
}

export function traceAdmission() {
  const trace = expectReturned(() => transitionLifecycleState(initialWork(), 'TRACE', 'Trace the scope.'));
  const allowed = nextRevision(trace);
  allowed.lifecycle.references.push(reference(allowed, 'source_plan', 'phase-source-plan'));
  expectReturned(() => validateLifecycleProgress(trace, allowed));

  const before = initialWork();
  const rejected = nextRevision(before);
  rejected.lifecycle.references.push(reference(rejected, 'source_plan', 'phase-source-plan-early'));
  expect(() => validateLifecycleProgress(before, rejected)).toThrow('source_plan cannot be admitted during INTAKE');
}

export function prematureSeal() {
  const before = planned(traced(initialWork(), 'seal-', 'Trace the scope.'), 'seal-', 'Authorize the plan.');
  const after = nextRevision(before);
  after.lifecycle.seal = {
    sealed_revision: after.revision,
    sealed_at: '2026-09-18T18:00:00.000Z',
    implementation_fingerprint: hash('e'),
  };
  const beforeImage = clone(before);
  const afterImage = clone(after);
  expect(after.lifecycle.seal.sealed_revision).toBe(after.revision);
  expect(() => validateLifecycleProgress(before, after)).toThrow('seal can only be created once during execution');
  expect(before).toEqual(beforeImage);
  expect(after).toEqual(afterImage);
}
