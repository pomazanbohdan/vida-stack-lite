import { expect } from 'bun:test';
import {
  transitionLifecycleState,
  validateLifecycleAggregate,
  type LifecycleArtifactKind,
} from '../../src/lifecycle/lifecycle-state.ts';
import { expectReturned } from './expect-rejection.ts';
import {
  type MutableWork,
  initialWork,
  advance,
  traced,
  planned,
  seal,
  clone,
  current,
  reference,
  reviewers,
  samePhase,
  hash,
} from './lifecycle-state-fixture.ts';

function missingReference(
  work: MutableWork,
  kind: LifecycleArtifactKind,
  target: MutableWork['lifecycle']['phase'],
  action: string,
) {
  const missing = clone(work);
  missing.lifecycle.references = missing.lifecycle.references.filter((item) => item.kind !== kind);
  expect(() => transitionLifecycleState(missing, target, action)).toThrow('current ' + kind + ' reference required');

  return missing;
}

function deniedDecision(work: MutableWork, kind: LifecycleArtifactKind, message: string) {
  const denied = clone(work);
  current(denied, kind).decision = 'rejected';
  expect(() => validateLifecycleAggregate(denied)).toThrow(message);
}

function readyForReview() {
  const trace = traced(initialWork(), 'phase-', 'Trace the accepted scope.');

  for (const kind of ['source_plan', 'acceptance_manifest'] as const)
    missingReference(trace, kind, 'PLAN', 'Authorize the plan.');
  const missingScope = missingReference(trace, 'implementation_scope', 'PLAN', 'Authorize the plan.');
  expect(Object.isFrozen(missingScope)).toBe(false);
  expect(Object.isFrozen(missingScope.binding)).toBe(false);
  expect(Object.isFrozen(missingScope.lifecycle.scope)).toBe(false);
  expect(Object.isFrozen(missingScope.lifecycle.references[0])).toBe(false);
  expect(trace.lifecycle.references.some((item) => item.kind === 'implementation_scope')).toBe(true);

  const plan = planned(trace, 'phase-', 'Authorize the plan.');

  for (const kind of [
    'execution_approval',
    'platform_knowledge',
    'implementation_policy',
    'change_impact_pre',
  ] as const) {
    missingReference(plan, kind, 'EXECUTE', 'Implement the approved scope.');
  }

  const missingDocumentation = missingReference(
    plan,
    'documentation_validation',
    'EXECUTE',
    'Implement the approved scope.',
  );

  expect(Object.isFrozen(missingDocumentation.binding)).toBe(false);
  expect(Object.isFrozen(missingDocumentation.lifecycle.scope)).toBe(false);

  const execution = advance(plan, 'EXECUTE', 'Implement the approved scope.');
  const sealed = seal(execution, 'phase-');

  const missingImplementation = missingReference(
    sealed,
    'implementation_result',
    'VERIFY',
    'Verify the implementation.',
  );

  expect(Object.isFrozen(missingImplementation.binding)).toBe(false);
  expect(Object.isFrozen(missingImplementation.lifecycle.scope)).toBe(false);

  const staleSeal = samePhase(sealed, (next) => {
    next.lifecycle.references.push(reference(next, 'scope_snapshot', 'phase-snapshot-after-seal'));
  });

  expect(staleSeal.lifecycle.seal?.sealed_revision).toBe(staleSeal.revision - 1);
  expect(() => transitionLifecycleState(staleSeal, 'VERIFY', 'Verify the implementation.')).toThrow(
    'current seal required',
  );

  return advance(sealed, 'VERIFY', 'Verify the implementation.');
}

export function phaseRequirements() {
  let work = readyForReview();
  const fingerprint = hash('e');
  deniedDecision(work, 'execution_approval', 'execution_approval is not approved');
  deniedDecision(work, 'documentation_validation', 'documentation_validation did not pass');
  const deniedCorrection = clone(work);
  deniedCorrection.lifecycle.references.push(
    reference(deniedCorrection, 'correction_authorization', 'phase-denied-correction', { decision: 'rejected' }),
  );
  expect(() => validateLifecycleAggregate(deniedCorrection)).toThrow('correction_authorization is not approved');

  work = samePhase(work, (next) => {
    next.lifecycle.assurance.review_generation = 1;
    next.lifecycle.assurance.delivery_cycle_id = 'phase-delivery';
    next.lifecycle.references.push(
      reference(next, 'review_packet', 'phase-review-packet', {
        generation: 1,
        implementation_fingerprint: fingerprint,
      }),
      reference(next, 'documentation_clear', 'phase-documentation-clear', {
        path: '.agent/phase-documentation-clear.json',
        generation: 1,
        implementation_fingerprint: fingerprint,
        delivery_cycle_id: 'phase-delivery',
        decision: 'pass',
      }),
    );

    reviewers(next, 1, fingerprint, 'phase-');
  });

  for (const [kind, message] of [
    ['documentation_clear', 'documentation_clear did not pass'],
    ['review_receipt', 'review_receipt did not pass'],
    ['reverse_validation', 'reverse_validation did not pass'],
  ] as const) {
    deniedDecision(work, kind, message);
  }

  expect(() => transitionLifecycleState(work, 'DELIVERY', 'Wait for current-version testing.')).toThrow(
    'current delivery_manifest reference required',
  );

  for (const kind of ['documentation_clear', 'review_receipt', 'reverse_validation'] as const) {
    const missing = clone(work);
    const index = missing.lifecycle.references.findIndex((item) => item.kind === kind);
    expect(index).toBeGreaterThanOrEqual(0);

    if (kind === 'review_receipt' || kind === 'reverse_validation') missing.lifecycle.references.splice(index, 1);
    else missing.lifecycle.references = missing.lifecycle.references.filter((item) => item.kind !== kind);

    const message =
      kind === 'review_receipt'
        ? 'delivery requires three reviews'
        : kind === 'reverse_validation'
          ? 'delivery requires three reverse validations'
          : 'current documentation_clear reference required';

    expect(() => transitionLifecycleState(missing, 'DELIVERY', 'Wait for current-version testing.')).toThrow(message);
  }
}

export function singletonEvidence() {
  let work = traced(initialWork(), 'singleton-', 'Trace the accepted scope.', 'implementation-scope', true);

  const traceSingletons: readonly LifecycleArtifactKind[] = [
    'source_plan',
    'acceptance_manifest',
    'implementation_scope',
    'scope_snapshot',
  ];

  for (const kind of traceSingletons) {
    const duplicate = clone(work);
    duplicate.lifecycle.references.push(reference(duplicate, kind, `duplicate-${kind}`));
    expect(() => validateLifecycleAggregate(duplicate)).toThrow(`multiple current ${kind} references`);
  }

  work = planned(work, 'singleton-', 'Authorize the accepted plan.');

  const planSingletons: readonly LifecycleArtifactKind[] = [
    'execution_approval',
    'platform_knowledge',
    'implementation_policy',
    'change_impact_pre',
    'documentation_validation',
  ];

  for (const kind of planSingletons) {
    const duplicate = clone(work);
    duplicate.lifecycle.references.push(
      reference(
        duplicate,
        kind,
        `duplicate-${kind}`,
        kind === 'execution_approval'
          ? { decision: 'approved' }
          : kind === 'documentation_validation'
            ? { decision: 'pass' }
            : {},
      ),
    );
    expect(() => validateLifecycleAggregate(duplicate)).toThrow(`multiple current ${kind} references`);
  }

  work = advance(work, 'EXECUTE', 'Implement the approved scope.');
  const fingerprint = hash('e');
  work = seal(work, 'singleton-', null);
  const duplicateImpactPost = clone(work);
  duplicateImpactPost.lifecycle.references.push(
    reference(duplicateImpactPost, 'change_impact_post', 'duplicate-impact-post', {
      implementation_fingerprint: fingerprint,
    }),
  );
  expect(() => validateLifecycleAggregate(duplicateImpactPost)).toThrow(
    'multiple current change_impact_post references',
  );
}

export function scopeSnapshots() {
  const trace = traced(initialWork(), 'snapshot-', 'Trace the accepted scope.', 'implementation-scope');

  const traceWithSnapshot = samePhase(trace, (next) =>
    next.lifecycle.references.push(reference(next, 'scope_snapshot', 'snapshot-trace')),
  );

  expectReturned(() => validateLifecycleAggregate(traceWithSnapshot));

  const retainedSnapshotPlan = advance(traceWithSnapshot, 'PLAN', 'Keep the admitted trace snapshot.');
  expect(retainedSnapshotPlan.lifecycle.references.some((item) => item.record_id === 'snapshot-trace')).toBe(true);

  const plan = advance(trace, 'PLAN', 'Open the planned scope.');
  expectReturned(() =>
    samePhase(plan, (next) => next.lifecycle.references.push(reference(next, 'scope_snapshot', 'snapshot-plan'))),
  );

  const authorized = planned(trace, 'snapshot-', 'Authorize the accepted scope.');
  const execute = advance(authorized, 'EXECUTE', 'Execute scope.');
  expectReturned(() =>
    samePhase(execute, (next) => next.lifecycle.references.push(reference(next, 'scope_snapshot', 'snapshot-execute'))),
  );

  const sealed = seal(execute, 'snapshot-', 'implementation', false);
  const verify = advance(sealed, 'VERIFY', 'Verify the sealed scope.');
  expectReturned(() =>
    samePhase(verify, (next) => next.lifecycle.references.push(reference(next, 'scope_snapshot', 'snapshot-verify'))),
  );
}
