import { expect } from 'bun:test';
import { plan, closedLauncher, nativeReceipt, completedBatch } from './mutation-map-fixture.ts';
import {
  planMutationBatches,
  validateNativeMutationPartitionProof,
  mutationGeneratedUniverse,
  type NativeMutationArtifactRef,
  type NativeMutationProofEvidence,
  type NativeMutationReceiptReference,
} from '../../tooling/mutation-map.ts';
import { sha256 } from '../../tooling/bun-coverage-evidence.ts';
import { root, binding } from './mutation-map-binding.ts';

function nativeProofFixture() {
  const items = Array.from({ length: 3 }, (_, index) => {
    const item = plan(String(index + 10));
    item.mutant.location = {
      start: { line: index, column: 0 },
      end: { line: index, column: 4 },
    };

    return item;
  });

  const universe = mutationGeneratedUniverse(
    root,
    binding,
    items.map(({ mutant }) => mutant),
  );

  const planned = planMutationBatches(root, binding, universe, 2);
  const tests = ['tests/one.test.ts', 'tests/two.test.ts'];

  const artifact = (file: string, digest: string): NativeMutationArtifactRef => ({
    file,
    bytes: 12,
    sha256: sha256(digest),
  });

  const receipt = (id: string | null, digest: string) => {
    const prefix = id === null ? 'baseline' : 'mutant-' + id;

    return nativeReceipt(binding, tests, id, artifact(prefix + '-receipt.json', digest), {
      artifact: artifact(prefix + '-launcher.json', digest),
      result: closedLauncher(101, id === null ? 0 : 1),
    });
  };

  const batches: NativeMutationProofEvidence['batches'][number][] = planned.batches.map((batch, index) => ({
    artifact: artifact(`batch-${index}.json`, String.fromCharCode(98 + index)),
    value: completedBatch(
      binding,
      planned.universe_sha256,
      index,
      batch.local_ids.map((local_id, offset) => ({ identity: batch.identities[offset]!, local_id, status: 'killed' })),
    ),
  }));

  const receipts = new Map<string, NativeMutationReceiptReference>(
    universe.mutants.map((row, index) => [row.local_id, receipt(row.local_id, String.fromCharCode(100 + index))]),
  );

  const baselineReceipt = receipt(null, 'g');

  const evidence: NativeMutationProofEvidence & { receipts: typeof receipts } = {
    tests,
    artifacts: {
      generated_image: artifact('generated-image.json', 'h'),
      batch_plan: artifact('batch-plan.json', 'i'),
      input_descriptor: artifact('input-descriptor.json', 'j'),
    },
    baseline: {
      status: 'passed',
      cases: [
        { test_file: tests[0]!, name: 'baseline case', outcome: 'passed' },
        { test_file: tests[1]!, name: 'baseline skipped case', outcome: 'skipped' },
      ],
      native_receipt: baselineReceipt,
      artifact: artifact('baseline.json', 'k'),
    },
    batches,
    receipts,
  };

  return { universe, planned, evidence };
}

function expectRejectedNativeProof(change: (fixture: ReturnType<typeof nativeProofFixture>) => void): void {
  const fixture = nativeProofFixture();
  change(fixture);
  expect(() =>
    validateNativeMutationPartitionProof(root, binding, fixture.universe, fixture.planned, fixture.evidence),
  ).toThrow();
}

export function complete() {
  const fixture = nativeProofFixture();

  const proof = validateNativeMutationPartitionProof(
    root,
    binding,
    fixture.universe,
    fixture.planned,
    fixture.evidence,
  );

  expect(proof.schema).toBe('NativeMutationPartitionProof/v1');
  expect(proof.qualification_scope).toBe('partition');
  expect(proof.full_qualification).toBe(false);
  expect(proof.mutants).toHaveLength(fixture.universe.mutants.length);
  expect(proof.mutants.map(({ local_id }) => local_id).sort()).toEqual(
    fixture.universe.mutants.map(({ local_id }) => local_id).sort(),
  );
  expect(proof.mutants.every((row) => row.outcome === 'assertion-confirmed-killed')).toBe(true);
  expect(fixture.evidence.baseline.cases).toEqual(proof.baseline.cases);
  expect(proof.batches.map(({ index }) => index)).toEqual(fixture.planned.batches.map((_, index) => index));
}

type Proof = ReturnType<typeof nativeProofFixture>;

type Batch = Proof['evidence']['batches'][number]['value'];

function rejectBatch(change: (batch: Batch, other: Batch) => Partial<Batch>) {
  expectRejectedNativeProof(({ evidence }) => {
    const patch = change(evidence.batches[0]!.value, evidence.batches[1]!.value);
    evidence.batches = evidence.batches.map((batch, index) =>
      index === 0 ? { ...batch, value: { ...batch.value, ...patch } } : batch,
    );
  });
}

function rejectReceipt(change: (receipt: NativeMutationReceiptReference) => NativeMutationReceiptReference) {
  expectRejectedNativeProof(({ universe, evidence }) => {
    const id = universe.mutants[0]!.local_id;
    evidence.receipts.set(id, change(evidence.receipts.get(id)!));
  });
}

export function pending() {
  expectRejectedNativeProof((fixture) => {
    fixture.universe = {
      ...fixture.universe,
      mutants: fixture.universe.mutants.map((row, index) =>
        index === 0 ? { ...row, generated_status: 'Ignored' } : row,
      ),
    };
  });
}

export function membership() {
  rejectBatch(({ results }, other) => ({ results: [{ ...other.results[0]! }, results[1]!] }));
  rejectBatch(({ results }) => ({ results: [results[0]!, { ...results[0]! }] }));
  rejectBatch(({ results }) => ({ results: [{ ...results[0]!, local_id: 'foreign-id' }, results[1]!] }));
}

export function indices() {
  rejectBatch(({ results }) => ({ results: [results[1]!, results[0]!] }));
  expectRejectedNativeProof((fixture) => {
    const first = fixture.evidence.batches[0]!;
    fixture.evidence.batches = fixture.evidence.batches.map((batch, index) =>
      index === 1 ? { ...batch, value: { ...batch.value, index: first.value.index } } : batch,
    );
  });
  expectRejectedNativeProof((fixture) => {
    fixture.evidence.batches = fixture.evidence.batches.slice(0, -1);
  });
}

export function baseline() {
  rejectReceipt((receipt) => ({ ...receipt, active_mutant_id: 'different-id' }));
  expectRejectedNativeProof(({ evidence }) => {
    const { baseline } = evidence;
    evidence.baseline = {
      ...baseline,
      native_receipt: { ...baseline.native_receipt, active_mutant_id: 'unexpected-activation' },
    };
  });
  expectRejectedNativeProof(({ evidence }) => {
    evidence.baseline = { ...evidence.baseline, status: 'unknown' };
  });

  for (const row of [
    { test_file: 'tests/one.test.ts', name: 'failed census', outcome: 'failed' },
    { test_file: 'tests/foreign.test.ts', name: 'foreign census', outcome: 'passed' },
    { test_file: 'tests/one.test.ts', name: 'skipped only', outcome: 'skipped' },
  ] as const)
    expectRejectedNativeProof(({ evidence }) => {
      evidence.baseline = { ...evidence.baseline, cases: [row] };
    });
  expectRejectedNativeProof(({ evidence }) => {
    evidence.baseline = { ...evidence.baseline, cases: evidence.baseline.cases.slice(0, 1) };
  });
}

export function interruption() {
  for (const status of ['survived', 'unknown'])
    rejectBatch(({ results }) => {
      const row = { ...results[0]! };
      Reflect.set(row, 'status', status);

      return { results: [row, results[1]!] };
    });
  rejectBatch(() => ({ complete: false, interrupted: true }));
  rejectBatch(() => ({ budget_exhausted: true }));
  rejectBatch(() => ({ resource_blocked: { observed_path: '/owned', available_bytes: '0' } }));
  rejectBatch(() => ({ binding: { ...binding, input_fingerprint: '0'.repeat(64) } }));
  expectRejectedNativeProof((fixture) => {
    const changedDigest = '0'.repeat(64);
    fixture.planned = { ...fixture.planned, universe_sha256: changedDigest };
    fixture.evidence.batches = fixture.evidence.batches.map((batch) => ({
      ...batch,
      value: { ...batch.value, universe_sha256: changedDigest },
    }));
  });
}

type LauncherResult = NativeMutationReceiptReference['launcher']['result'];

function rejectLauncher(change: (result: LauncherResult) => Partial<LauncherResult>) {
  rejectReceipt((receipt) => {
    const { launcher } = receipt;

    return { ...receipt, launcher: { ...launcher, result: { ...launcher.result, ...change(launcher.result) } } };
  });
}

export function exitCodes() {
  for (const exitCode of [0, 2, null]) rejectLauncher(() => ({ exitCode }));
  expectRejectedNativeProof(({ evidence }) => {
    evidence.baseline.native_receipt.launcher.result.exitCode = 1;
  });
}

export function custody() {
  rejectReceipt((receipt) => {
    const broken = { ...receipt };
    Reflect.set(broken, 'launcher', undefined);

    return broken;
  });
  rejectLauncher(() => ({ output_capture: { complete: false } }));
  rejectLauncher(({ output_capture: capture }) => {
    if (!capture?.complete) throw new Error('Expected a complete fixture capture.');

    return { output_capture: { ...capture, stdout: { ...capture.stdout, bytes: 1, truncated: true } } };
  });
  rejectLauncher(({ processCustody }) => ({
    processCustody: { ...processCustody!, processGroupTerminationObserved: false },
  }));
}
