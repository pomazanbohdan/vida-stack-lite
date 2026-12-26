import { expect } from 'bun:test';
import {
  transitionLifecycleState,
  validateLifecycleAggregate,
  validateLifecycleProgress,
  type DocumentationVerificationContext,
  type LifecycleArtifactKind,
} from '../../src/lifecycle/lifecycle-state.ts';
import { expectReturned } from './expect-rejection.ts';
import {
  type MutableReference,
  type MutableWork,
  initialWork,
  traced,
  planned,
  advance,
  seal,
  hash,
  clone,
  reference,
  reviewers,
  add,
  samePhase,
  current,
} from './lifecycle-state-fixture.ts';
import { verifyDocumentationClearReference } from '../../src/documentation/clear.ts';

import { capture, review, receipts, type Capture, type Fixture } from './lifecycle-state-clear.ts';

function rejectDuplicates(
  work: MutableWork,
  cases: readonly (readonly [LifecycleArtifactKind, Partial<MutableReference>])[],
) {
  for (const [kind, extra] of cases) {
    const duplicate = clone(work);
    duplicate.lifecycle.references.push(reference(duplicate, kind, 'duplicate-' + kind, extra));
    expect(() => validateLifecycleAggregate(duplicate)).toThrow('multiple current ' + kind + ' references');
  }
}

function correction(work: MutableWork, action: string, count: number) {
  const corrected = advance(work, 'EXECUTE', action);
  expect(corrected.lifecycle.seal).toBeNull();
  expect(corrected.lifecycle.assurance.correction_count).toBe(count);
  expect(corrected.lifecycle.assurance.review_generation).toBe(work.lifecycle.assurance.review_generation + 1);
  expect(corrected.lifecycle.assurance.delivery_cycle_id).toBeNull();

  return corrected;
}

function rejectStaleCycle(verifiedAgain: MutableWork, firstClear: Capture) {
  const { record_id: firstRecordId, clearContext } = firstClear;
  const mismatchedGeneration = clone(verifiedAgain);
  current(mismatchedGeneration, 'documentation_clear').generation = 1;
  expect(() =>
    transitionLifecycleState(
      mismatchedGeneration,
      'DELIVERY',
      'Reject mismatched CLEAR reference generation.',
      clearContext,
    ),
  ).toThrow('documentation CLEAR generation invalid');
  const staleCurrent = clone(verifiedAgain);

  const staleReference = current(staleCurrent, 'documentation_clear');
  staleReference.path = firstClear.path;
  staleReference.sha256 = firstClear.sha256;
  staleReference.record_id = firstRecordId;
  expect(() =>
    transitionLifecycleState(staleCurrent, 'DELIVERY', 'Reject the previous CLEAR cycle.', clearContext),
  ).toThrow('lifecycle reference identity');
  expect(() =>
    verifyDocumentationClearReference({
      ...clearContext,
      source_revision: verifiedAgain.binding.work_source_revision,
      scope_paths: verifiedAgain.lifecycle.scope.allowed_paths,
      reference_path: firstClear.path,
      reference_sha256: firstClear.sha256,
      reference_id: firstRecordId,
      expected_cycle: 2,
    }),
  ).toThrow('documentation CLEAR reference generation invalid');
}

async function secondReview(corrected: MutableWork, fixture: Fixture) {
  const secondFingerprint = hash('f');
  const sealed = seal(corrected, '', 'implementation-2', false, secondFingerprint, '2026-09-18T19:00:00.000Z');
  const verify = advance(sealed, 'VERIFY', 'Review the corrected implementation.');
  const secondClear = await capture(fixture);
  expect(secondClear.path).toContain('documentation-closeout-0002.v1.json');

  const verifiedAgain = samePhase(verify, (next) => {
    next.lifecycle.assurance.delivery_cycle_id = 'delivery-2';
    review(next, secondClear, 2, secondFingerprint, '-2');
    next.lifecycle.references.push(
      reference(next, 'delivery_manifest', 'manifest-2', {
        implementation_fingerprint: secondFingerprint,
        delivery_cycle_id: 'delivery-2',
      }),
    );
    reviewers(next, 2, secondFingerprint);
    next.lifecycle.references.push(
      reference(next, 'validation_receipt', 'validation-2', {
        implementation_fingerprint: secondFingerprint,
        decision: 'pass',
      }),
      reference(next, 'test_receipt', 'test-2', {
        implementation_fingerprint: secondFingerprint,
        decision: 'pass',
      }),
      reference(next, 'dispatch_reservation', 'reservation-2'),
      reference(next, 'dispatch_attestation', 'attestation-2'),
    );
  });

  rejectDuplicates(verifiedAgain, [
    ['implementation_result', { implementation_fingerprint: secondFingerprint }],
    ['test_receipt', { implementation_fingerprint: secondFingerprint, decision: 'pass' }],
    ['review_packet', { generation: 2, implementation_fingerprint: secondFingerprint }],
    [
      'documentation_clear',
      {
        path: '.agent/duplicate-documentation-clear.json',
        generation: 2,
        implementation_fingerprint: secondFingerprint,
        decision: 'pass',
      },
    ],
    ['delivery_manifest', { implementation_fingerprint: secondFingerprint, delivery_cycle_id: 'delivery-2' }],
  ]);

  return verifiedAgain;
}

function correctDelivery(verifiedAgain: MutableWork, clearContext: DocumentationVerificationContext) {
  const secondFingerprint = hash('f');
  const correctedDelivery = advance(verifiedAgain, 'DELIVERY', 'Deliver corrected work.', clearContext);
  expect(correctedDelivery.lifecycle.phase).toBe('DELIVERY');

  const deliveryAuthorized = samePhase(
    correctedDelivery,
    (next) =>
      next.lifecycle.references.push(
        reference(next, 'correction_authorization', 'delivery-correction', { decision: 'approved' }),
        reference(next, 'feedback_consumption', 'delivery-consumption'),

        ...receipts(next, secondFingerprint, 'delivery-2', '-receipt'),
        reference(next, 'feedback', 'delivery-feedback', {
          implementation_fingerprint: secondFingerprint,
          delivery_cycle_id: 'delivery-2',
          decision: 'feedback',
        }),
      ),
    clearContext,
  );

  rejectDuplicates(deliveryAuthorized, [
    ['delivery_receipt', { implementation_fingerprint: secondFingerprint, delivery_cycle_id: 'delivery-2' }],
    ['runtime_receipt', { implementation_fingerprint: secondFingerprint, delivery_cycle_id: 'delivery-2' }],
    ['user_testing_receipt', { implementation_fingerprint: secondFingerprint, delivery_cycle_id: 'delivery-2' }],
    [
      'feedback',
      {
        implementation_fingerprint: secondFingerprint,
        delivery_cycle_id: 'delivery-2',
        decision: 'feedback',
      },
    ],
    ['feedback_consumption', {}],
    ['correction_authorization', { decision: 'approved' }],
  ]);
  const deliveryCorrected = correction(deliveryAuthorized, 'Apply the authorized delivery correction.', 2);
  expect(deliveryCorrected.lifecycle.phase).toBe('EXECUTE');
  expect(
    deliveryCorrected.lifecycle.references.find((item) => item.record_id === 'delivery-consumption')?.disposition,
  ).toBe('consumed');
  expect(deliveryCorrected.lifecycle.references.find((item) => item.record_id === 'manifest-2')?.disposition).toBe(
    'retired',
  );

  for (const recordId of [
    'delivery-receipt',
    'runtime-receipt',
    'user-testing-receipt',
    'delivery-feedback',
    'delivery-correction',
    'review-2-1',
    'review-2-2',
    'review-2-3',
    'reverse-2-1',
    'reverse-2-2',
    'reverse-2-3',
  ])
    expect(deliveryCorrected.lifecycle.references.find((item) => item.record_id === recordId)?.disposition).toBe(
      'retired',
    );
}

function correctAgain(verifiedAgain: MutableWork) {
  expect(() => transitionLifecycleState(verifiedAgain, 'EXECUTE', 'Reuse stale correction authority.')).toThrow(
    'current correction_authorization reference required',
  );

  const secondAuthorized = add(
    verifiedAgain,
    reference(verifiedAgain, 'correction_authorization', 'correction-2', { decision: 'approved' }),
    reference(verifiedAgain, 'feedback_consumption', 'consumption-2'),
  );

  const secondCorrected = correction(secondAuthorized, 'Apply the next authorized correction.', 2);

  for (const recordId of ['validation-2', 'test-2', 'reservation-2', 'attestation-2', 'review-packet-2'])
    expect(secondCorrected.lifecycle.references.find((item) => item.record_id === recordId)?.disposition).toBe(
      'retired',
    );
  const retained = verifiedAgain.lifecycle.references.filter((item) => item.disposition !== 'current');
  expect(retained.length).toBeGreaterThan(0);

  for (const item of retained)
    expect(secondCorrected.lifecycle.references.find((next) => next.record_id === item.record_id)).toEqual(item);
  expectReturned(() => validateLifecycleProgress(secondAuthorized, secondCorrected));
}

export async function correctionCycles(fixture: Fixture) {
  const trace = traced(initialWork(), '', 'Plan.');
  const plan = planned(trace, '', 'Authorize.');
  const execution = advance(plan, 'EXECUTE', 'Implement.');
  const verified = advance(seal(execution), 'VERIFY', 'Review.');
  const firstClear = await capture(fixture);

  let work = samePhase(verified, (next) => {
    next.lifecycle.assurance.review_generation = 1;
    review(next, firstClear, 1, hash('e'), '-1');
  });

  work = add(
    work,
    reference(work, 'correction_authorization', 'correction', { decision: 'approved' }),
    reference(work, 'feedback_consumption', 'consumption'),
  );

  const corrected = correction(work, 'Apply the authorized correction.', 1);
  expectReturned(() => validateLifecycleProgress(work, corrected));
  expect(corrected.lifecycle.references.find((item) => item.kind === 'implementation_result')?.disposition).toBe(
    'retired',
  );
  expect(corrected.lifecycle.references.find((item) => item.record_id === 'impact-post')?.disposition).toBe('retired');
  expect(corrected.lifecycle.references.find((item) => item.kind === 'feedback_consumption')?.disposition).toBe(
    'consumed',
  );
  expect(corrected.lifecycle.references.find((item) => item.kind === 'correction_authorization')?.disposition).toBe(
    'retired',
  );
  expect(corrected.lifecycle.references.find((item) => item.kind === 'documentation_clear')?.disposition).toBe(
    'retired',
  );

  const verifiedAgain = await secondReview(corrected, fixture);
  rejectStaleCycle(verifiedAgain, firstClear);
  correctDelivery(verifiedAgain, firstClear.clearContext);
  correctAgain(verifiedAgain);
  expect(() => validateLifecycleProgress(work, { ...corrected, revision: corrected.revision + 1 })).toThrow();
}
