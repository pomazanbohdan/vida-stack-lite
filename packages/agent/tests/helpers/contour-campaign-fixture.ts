import type { MutationProcessResult } from '../../tooling/mutation-evidence.ts';

export function processResult(overrides: Partial<MutationProcessResult> = {}): MutationProcessResult {
  return {
    exitCode: 0,
    signal: null,
    spawnError: null,
    timedOut: false,
    processCustody: {
      pid: 42,
      scope: 'owned-process-group',
      terminationObserved: true,
      processGroupTerminationObserved: true,
      unrefCalled: false,
      attempts: [],
    },
    output_capture: {
      complete: true,
      stdout: { bytes: 0, sha256: 'a'.repeat(64), retained_bytes: 0, truncated: false },
      stderr: { bytes: 0, sha256: 'b'.repeat(64), retained_bytes: 0, truncated: false },
    },
    ...overrides,
  };
}
