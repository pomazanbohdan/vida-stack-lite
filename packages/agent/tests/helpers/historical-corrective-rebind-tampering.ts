import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  historicalBaselineAssignments,
  type HistoricalCorrectiveSuccessorRequest,
} from '../../src/orchestration/historical-corrective-rebind.ts';
import type { DeliveredContinuationProof } from '../../src/orchestration/delivered-work-continuation.ts';
import { createFailedFinalCorrectionFixture } from './failed-final-correction-fixture.ts';
import { rebindPlanSubstitutions } from './rebind-plan-substitutions.ts';
import {
  json,
  sha,
  digestOf,
  record,
  mutableFixtureCopy,
  setHostFence,
  type TransitionEdits,
} from './historical-corrective-rebind-support.ts';

function verifyBaselineSelection(
  root: string,
  proof: DeliveredContinuationProof,
  operationPath: string,
  original: Buffer,
) {
  const workflow = (stages: readonly { id: string; assignments: { role: string; profile?: string }[] }[]) =>
    JSON.stringify({ workflows: { review: { stages } } });

  const selected = { role: 'reviewer', profile: 'local' };

  const fallback = workflow([
    { id: 'check', assignments: [] },
    { id: 'check', assignments: [selected] },
  ]);

  const read = (text: string) => {
    const plan = { baseline_yaml: text, baseline_inputs: { flows: { text: fallback } } };
    writeFileSync(operationPath, JSON.stringify({ plan }));

    return historicalBaselineAssignments(root, proof, 'review');
  };

  try {
    expect(read('{}')?.get('check')).toEqual([selected]);
    expect(read(workflow([{ id: 'check', assignments: [{ role: 'missing-profile' }] }]))).toBeUndefined();
    expect(read('workflows: [')).toBeUndefined();
  } finally {
    writeFileSync(operationPath, original);
  }
}

export function verifyTampering(
  f: Omit<Awaited<ReturnType<typeof createFailedFinalCorrectionFixture>>, 'preparationPath'>,
  proof: Extract<DeliveredContinuationProof, { status: 'closed_config_transition_proven' }>,
  operationPath: string,
  successorRequest: (overrides?: Partial<HistoricalCorrectiveSuccessorRequest>) => HistoricalCorrectiveSuccessorRequest,
  deniedSuccessor: (request: HistoricalCorrectiveSuccessorRequest, pattern: RegExp) => void,
) {
  // Verifier-reaching negatives (V-a2fix-sonnet M-1): each retained record
  // below keeps a parseable baseline_yaml so the baseline audit passes and
  // the trusted D-3 verifier itself denies; deniedSuccessor asserts rows
  // unchanged, successor table included.
  const goodOperationBytes = readFileSync(operationPath);
  verifyBaselineSelection(f.root, proof, operationPath, goodOperationBytes);
  const receiptAbsPath = path.join(f.root, proof.transition.receipt_path);
  const goodReceiptBytes = readFileSync(receiptAbsPath);

  const retargetedProof = (mutate: (transition: TransitionEdits) => void): DeliveredContinuationProof => {
    const copy = mutableFixtureCopy(proof);
    const transition = record(copy.transition);
    mutate(transition);
    copy.transition_digest = canonicalJsonDigest(transition);

    return copy;
  };
  // B-1 pinpoint: delivery record carrying the wrong-formula (plan-only)
  // digest denies in the verifier's owner-formula digest check.

  const wrongFormula = record(JSON.parse(goodOperationBytes.toString('utf8')));
  wrongFormula.plan_digest = canonicalJsonDigest(wrongFormula.plan);
  const wrongFormulaBytes = Buffer.from(json(wrongFormula));
  writeFileSync(operationPath, wrongFormulaBytes);
  deniedSuccessor(
    successorRequest({
      sourceTransition: retargetedProof((transition) => {
        transition.operation_sha256 = sha(wrongFormulaBytes);
        transition.operation_plan_digest = wrongFormula.plan_digest;
      }),
    }),
    /trusted transition proof does not rebuild \(transition operation record content differs/,
  );
  writeFileSync(operationPath, goodOperationBytes);

  for (const mutate of rebindPlanSubstitutions) {
    const planTampered = record(JSON.parse(goodOperationBytes.toString('utf8')));
    mutate(record(planTampered.plan));
    planTampered.plan_digest = canonicalJsonDigest({
      schema: 'SourceDeliveryConfigRebindOperation/v1',
      plan: planTampered.plan,
    });
    const planTamperedBytes = Buffer.from(json(planTampered));
    writeFileSync(operationPath, planTamperedBytes);

    const sourceTransition = retargetedProof((transition) => {
      transition.operation_sha256 = sha(planTamperedBytes);
      transition.operation_plan_digest = planTampered.plan_digest;
    });

    deniedSuccessor(successorRequest({ sourceTransition }), /trusted transition proof does not rebuild/);
  }

  writeFileSync(operationPath, goodOperationBytes);
  // Receipt content mismatch (receipt config digest joined to proof target).
  const receiptTampered = record(JSON.parse(goodReceiptBytes.toString('utf8')));
  receiptTampered.config_digest = digestOf('foreign-receipt-config');
  const receiptTamperedBytes = Buffer.from(json(receiptTampered));
  writeFileSync(receiptAbsPath, receiptTamperedBytes);
  deniedSuccessor(
    successorRequest({
      sourceTransition: retargetedProof((transition) => {
        transition.receipt_sha256 = sha(receiptTamperedBytes);
      }),
    }),
    /trusted transition proof does not rebuild \(transition receipt record content differs/,
  );
  writeFileSync(receiptAbsPath, goodReceiptBytes);
  // Host retained fence differs from the proof fence (released, token swapped).
  setHostFence(f.database, f.store.workspaceId, {
    ...proof.transition.fence,
    token_digest: digestOf('foreign-fence-token'),
  });
  deniedSuccessor(
    successorRequest(),
    /trusted transition proof does not rebuild \(transition released fence differs from the Host retained fence\)/,
  );
  setHostFence(f.database, f.store.workspaceId, proof.transition.fence);
  // Host fence equals the proof fence, but its binding is not
  // fenceBinding(plan, plan_digest): the full A1 fence join denies.

  const fenceBindingTamperedProof = retargetedProof((transition) => {
    record(record(transition.fence).binding).closure_digest = digestOf('foreign-closure');
  });

  setHostFence(f.database, f.store.workspaceId, record(record(fenceBindingTamperedProof.transition).fence));
  deniedSuccessor(
    successorRequest({ sourceTransition: fenceBindingTamperedProof }),
    /trusted transition proof does not rebuild \(transition released fence differs from the retained operation plan\)/,
  );
  setHostFence(f.database, f.store.workspaceId, proof.transition.fence);
}
