import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { MutationProcessResult } from '../../tooling/mutation-evidence.ts';

export function prelaunchFixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-prelaunch-refusal-'));
  const stage = path.join(root, 'contour-stage-refusal_1');
  const output = path.join(root, 'published');
  mkdirSync(stage);

  const request = {
    commit: 'a'.repeat(40),
    boot: 'observed-boot',
    contour: 'main-host',
    lane: 'mutation' as const,
    output,
    timeout_ms: 930000,
    args: ['tooling/mutation-batch-pilot.ts', '--contour', 'main-host'],
  };

  const refusal = {
    schema: 'VidaContourStagePrelaunchResourceRefusal/v1',
    run_id: path.basename(stage),
    directory: stage,
    source_commit: request.commit,
    boot: request.boot,
    contour: request.contour,
    lane: request.lane,
    phase: 'prelaunch',
    launched: false,
    status: 'resource-refused',
    error: 'Campaign requires at least 2 GiB free.',
    resource_path: stage,
    available_bytes: '2104078336',
    minimum_free_bytes: '2147483648',
  };

  const file = path.join(stage, 'prelaunch-resource-refusal.json');
  writeFileSync(path.join(stage, 'request.json'), JSON.stringify(request));

  return { root, stage, output, request, refusal, file };
}

export function terminal(): MutationProcessResult {
  return {
    exitCode: 0,
    signal: null,
    spawnError: null,
    timedOut: false,
    processCustody: {
      pid: 1,
      scope: 'owned-process-group',
      terminationObserved: true,
      processGroupTerminationObserved: true,
      unrefCalled: false,
      attempts: [],
    },
    output_capture: {
      complete: true,
      stdout: { bytes: 0, retained_bytes: 0, sha256: 'a'.repeat(64), truncated: false },
      stderr: { bytes: 0, retained_bytes: 0, sha256: 'b'.repeat(64), truncated: false },
    },
  };
}
