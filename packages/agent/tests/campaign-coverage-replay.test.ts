import { expectRejection } from './helpers/expect-rejection.ts';
import { expect, test } from 'bun:test';
import { campaignImageRequest, campaignPartition } from '../tooling/contour-campaign.ts';
import { mutationPartitions } from '../tooling/mutation-partitions.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { contourAttempts, mergeContourProgress } from '../tooling/contour-progress.ts';
import { sha256 } from '../tooling/bun-coverage-evidence.ts';
import { validateFocusedCoverageCounters } from '../tooling/bun-coverage-report-validator.ts';
import { campaignEvidence } from '../tooling/contour-progress-cli.ts';
import { focusedCoverageDiagnosticReport } from '../tooling/run-bun-coverage.ts';
import { functionInventory } from '../tooling/function-inventory.ts';
import { createSyntheticCoverageFixture } from './synthetic-coverage-fixture.ts';
import { committedBudget, latestScopedCrapBudgetRef } from '../tooling/crap-gate.ts';
import { QUALITY_BUDGET_FILE } from '../tooling/quality-git-snapshot.ts';

test('installer replay selects the reviewed budget with the current function inventory', () => {
  const reference = latestScopedCrapBudgetRef('bun-cli-installer', ['bin/install.ts'], {});
  expect(reference).not.toBeNull();

  const budget = committedBudget(path.resolve(import.meta.dir, '../../..'), reference!, QUALITY_BUDGET_FILE);
  expect(budget.toString('utf8')).not.toContain('"bin/install.ts#fn:isRecord#0"');
});

test('retained SDK contours require bound SDK inputs before image reuse', async () => {
  const partition = campaignPartition(mutationPartitions().find((row) => row.name === 'bun-cli-run')!);
  const request = campaignImageRequest(partition);
  expect(request.reuseOnly).toBe(true);
  await expectRejection(
    request.prepareSdkInputs({ root: 'foreign', tests: request.selection.tests, selectedInputs: new Map() }),
    /bound to the VIDA agent package root/u,
  );
});

test('campaign replay checks the measured function against source even after the report digest is updated', async () => {
  const contour = {
    name: 'main-host',
    source: 'src/config/host-capability.ts',
    test: 'tests/host-capability-boundary.test.ts',
  };

  const fixture = await createSyntheticCoverageFixture({ focused: true, contour });

  try {
    const { root, reportPath, inputs, report } = fixture;
    const selection = inputs.test_selection;

    if (selection.mode !== 'focused-diagnostic') throw new Error('Expected focused inputs.');
    writeFileSync(reportPath, JSON.stringify(report));
    const validated = await validateFocusedCoverageCounters(reportPath, root, selection);

    const diagnostic = focusedCoverageDiagnosticReport({
      root,
      report,
      inputs,
      coverage: validated.coverage,
      sourceMaps: validated.canonical_source_maps,
      functions: new Map(
        inputs.sources.map(({ path: file }) => [
          file,
          functionInventory(inputs.input_bytes[file]!.toString('utf8'), file),
        ]),
      ),
    });

    const directory = path.join(root, 'coverage/bun-unified/diagnostics');
    const run = String(report.run_id);
    const artifact = path.join(directory, run + '.focused-coverage.json');
    const receipt = { artifact, commit: 'candidate', recorded_at: '2026-12-20T00:00:00.000Z' };
    mkdirSync(path.join(directory, 'operation-outcomes'), { recursive: true });
    writeFileSync(
      path.join(directory, 'operation-outcomes', run + '.json'),
      JSON.stringify({
        schema: 'VidaBunCoverageOperationOutcome/v1',
        run_id: run,
        status: 'BLOCKED',
        phase: 'complete',
        execution_complete: true,
        reservation_safe_to_release: true,
        report_rejected: false,
        report_validated: null,
        quality_complete: false,
        original_error_diagnostic: null,
        selection: { contour: contour.name, fingerprint: inputs.test_fingerprint },
        input_fingerprints: {
          source: inputs.source_fingerprint,
          tests: inputs.test_fingerprint,
          tools: inputs.tool_fingerprint,
        },
      }),
    );

    const replay = async () => {
      const bytes = Buffer.from(JSON.stringify(diagnostic));
      writeFileSync(artifact, bytes);
      const attempts = contourAttempts(diagnostic, receipt, sha256(bytes));
      const history = mergeContourProgress({ schema: 'VidaContourProgress/v1', attempts: [] }, attempts);

      await campaignEvidence(history.attempts, root, async () => {
        throw new Error('Unexpected image');
      });
    };

    await replay();
    const row = diagnostic.metrics[0]!.functions[0]!;
    Object.assign(row, { complexity: 2, crap: row.coverage === 1 ? 2 : 6 });
    await expectRejection(replay(), /validated shard counters/u);
  } finally {
    fixture.remove();
  }
});
