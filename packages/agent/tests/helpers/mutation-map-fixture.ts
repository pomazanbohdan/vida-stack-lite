import type { MutationBodyEvent } from '../../tooling/mutation-evidence.ts';
import path from 'node:path';
import { PlanKind, type Mutant, type MutantResult, type MutantTestPlan } from '@stryker-mutator/api/core';
import { createHash } from 'node:crypto';
import {
  canonicalMutationLocation,
  type NativeMutationBatchResult,
  type NativeMutationReceiptReference,
  type MutationMapBinding,
} from '../../tooling/mutation-map.ts';

const root = path.resolve('/mutation-map-fixture');

export function plan(id = '0', file = 'src/one.ts'): MutantTestPlan {
  const mutant: Mutant = {
    id,
    fileName: path.join(root, file),
    mutatorName: 'BooleanLiteral',
    replacement: 'false',
    location: { start: { line: 0, column: 0 }, end: { line: 0, column: 4 } },
  };

  return {
    plan: PlanKind.Run,
    mutant,
    netTime: 1,
    runOptions: {
      timeout: 1000,
      disableBail: true,
      activeMutant: mutant,
      sandboxFileName: mutant.fileName,
      mutantActivation: 'runtime',
      reloadEnvironment: true,
      testFilter: ['test:1'],
    },
  };
}

export function result(item = plan()): MutantResult {
  return {
    ...item.mutant,
    status: 'Killed',
    location: canonicalMutationLocation(item.mutant.location, 0),
    testsCompleted: 1,
    killedBy: ['test:1'],
  };
}

export function completeCapture(bytes: Buffer) {
  return {
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    retained_bytes: bytes.length,
    truncated: false,
  };
}

export function closedLauncher(pid: number, exitCode: number, stdout = Buffer.alloc(0), stderr = Buffer.alloc(0)) {
  return {
    exitCode,
    signal: null,
    spawnError: null,
    timedOut: false,
    processCustody: {
      pid,
      scope: 'owned-process-group' as const,
      terminationObserved: true,
      processGroupTerminationObserved: true,
      unrefCalled: false,
      attempts: [],
    },
    output_capture: { complete: true as const, stdout: completeCapture(stdout), stderr: completeCapture(stderr) },
  };
}

export function nativeReceipt(
  binding: MutationMapBinding,
  tests: readonly string[],
  id: string | null,
  artifact: NativeMutationReceiptReference['artifact'],
  launcher: NativeMutationReceiptReference['launcher'],
): NativeMutationReceiptReference {
  return { artifact, launcher, binding, tests, active_mutant_id: id, activation_hit_count: id === null ? 0 : 1 };
}

export function completedBatch(
  binding: MutationMapBinding,
  universe_sha256: string,
  index: number,
  results: NativeMutationBatchResult['results'],
): NativeMutationBatchResult {
  return {
    schema: 'MutationBatchPilotResult/v2',
    binding,
    universe_sha256,
    index,
    elapsed_ms: 1,
    complete: true,
    interrupted: false,
    budget_exhausted: false,
    resource_blocked: null,
    results,
  };
}

export function assertionBody(
  file = 'tests/one.test.mjs',
  id = 1,
  source: 'bun-expect' | 'node-assert' = 'bun-expect',
) {
  return {
    schema: 'MutationBodyEvent/v1',
    test_file: file,
    kind: 'body',
    body_id: id,
    assertion_cause: true,
    assertion_source: source,
  } satisfies MutationBodyEvent;
}
