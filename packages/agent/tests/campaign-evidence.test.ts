import { expectRejection } from './helpers/expect-rejection.ts';
import { test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { contourAttempts, mergeContourProgress } from '../tooling/contour-progress.ts';
import { campaignSelection } from '../tooling/contour-campaign.ts';
import { sha256 } from '../tooling/bun-coverage-evidence.ts';

test('only a matching retained coverage run can remove a contour from the work queue', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'coverage-resume-'));

  try {
    const artifact = path.join(root, 'coverage.json');
    const receipt = { artifact, commit: 'candidate', recorded_at: '2026-12-20T00:00:00.000Z' };
    const contour = 'main-host';
    const file = 'src/config/host-capability.ts';
    const suite = 'tests/host-capability-boundary.test.ts';
    const hash = 'a'.repeat(64);
    const sources = [{ path: file, sha256: hash }];
    const full = { covered: 1, total: 1 };
    const functions = [{ identity: file + '#guard', complexity: 1, coverage: 1, crap: 1 }];

    const report = {
      schema: 'VidaBunFocusedCoverageDiagnostic/v1',
      qualification_scope: 'focused-diagnostic',
      full_qualification: false,
      function_coverage_kind: 'function-entry-binary',
      run_id: 'run',
      sources,
      module_inputs: sources,
      test_inputs: [{ path: suite, sha256: hash }],
      tool_inputs: [{ path: 'bun.lock', sha256: hash }],
      test_selection: { contour, tests: [suite] },
      tool_fingerprint: hash,
      source_fingerprint: hash,
      test_fingerprint: hash,
      manifest_sha256: hash,
      shards: [{ status: 0, signal: null, error: null, unknown: false }],
      metrics: [{ file, functions, coverage: { functions: full, lines: full, statements: full, branches: full } }],
    };

    const bytes = Buffer.from(JSON.stringify(report));
    writeFileSync(artifact, bytes);
    mkdirSync(path.join(root, 'operation-outcomes'));
    const outcome = path.join(root, 'operation-outcomes/run.json');

    const operation = {
      schema: 'VidaBunCoverageOperationOutcome/v1',
      run_id: 'run',
      status: 'BLOCKED',
      phase: 'complete',
      execution_complete: true,
      reservation_safe_to_release: true,
      report_rejected: false,
      report_validated: null,
      quality_complete: false,
      original_error_diagnostic: null,
      selection: { contour, fingerprint: hash },
      input_fingerprints: { source: hash, tests: hash, tools: hash },
    };

    writeFileSync(outcome, JSON.stringify(operation));
    const attempts = contourAttempts(report, receipt, sha256(bytes));
    const snapshot = mergeContourProgress({ schema: 'VidaContourProgress/v1', attempts: [] }, attempts);

    const select = () =>
      campaignSelection(snapshot, receipt.commit, { mode: 'unclosed', coverageOnly: true, plan: true });

    await expectRejection(select(), /Campaign coverage path is not canonical/u);

    for (const change of [
      { status: 'UNKNOWN' },
      { execution_complete: false },
      { phase: 'pending' },
      { reservation_safe_to_release: false },
      { report_rejected: true },
      { report_validated: true },
      { quality_complete: true },
      { original_error_diagnostic: 'failure' },
    ]) {
      writeFileSync(outcome, JSON.stringify({ ...operation, ...change }));
      await expectRejection(select(), /Campaign coverage outcome is not a completed focused diagnostic/u);
    }

    writeFileSync(outcome, JSON.stringify(operation));
    snapshot.attempts[0]!.max_cc = 9;
    await expectRejection(select(), /retained evidence/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
