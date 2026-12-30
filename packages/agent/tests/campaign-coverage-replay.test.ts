import { expectRejection } from './helpers/expect-rejection.ts';
import { expect, test } from 'bun:test';
import { campaignImageRequest, campaignPartition } from '../tooling/contour-campaign.ts';
import { maintainedSourceInventory } from '../tooling/maintained-source-inventory.ts';
import { mutationPartitions, mutationPartitionSources } from '../tooling/mutation-partitions.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { contourAttempts, mergeContourProgress } from '../tooling/contour-progress.ts';
import { sha256 } from '../tooling/bun-coverage-evidence.ts';
import { validateFocusedCoverageCounters } from '../tooling/bun-coverage-report-validator.ts';
import { campaignEvidence, writeContourOutput } from '../tooling/contour-progress-cli.ts';
import { focusedCoverageDiagnosticReport } from '../tooling/run-bun-coverage.ts';
import { functionInventory } from '../tooling/function-inventory.ts';
import { createSyntheticCoverageFixture } from './synthetic-coverage-fixture.ts';
import { latestScopedCrapBudgetRef } from '../tooling/crap-gate.ts';

test('installer replay selects a registered budget newer than the retired review', () => {
  const reference = latestScopedCrapBudgetRef('bun-cli-installer', ['bin/install.ts'], {});
  expect(reference).toBe('ebdc0e433f8cc6814bd373dea48a23785b3c3ec2');
});

test('empty contour output never reaches a stream that rejects truncation', async () => {
  let writes = 0;
  await writeContourOutput('stdout', '', async () => {
    writes++;
    throw new Error('EINVAL: invalid argument, ftruncate');
  });
  expect(writes).toBe(0);
});

test('host ledger rollover modules are owned by one active mutation partition', () => {
  const sources = ['src/config/host-ledger-archive.ts', 'src/config/host-ledger-rollover-schema.ts'];
  const owners = mutationPartitions().filter((row) => row.sources?.some((source) => sources.includes(source)));

  expect(owners).toHaveLength(1);
  expect(owners[0]).toMatchObject({
    name: 'bun-host-ledger-rollover',
    environment: 'bun',
    sources,
    tests: ['tests/host-ledger-archive.test.ts', 'tests/host-ledger-rollover-rehearsal.test.ts'],
  });
});

test('mastra engine and policy graph modules are owned by one active mutation partition', () => {
  const engine = mutationPartitions().filter((row) => row.sources?.includes('src/orchestration/mastra-engine.ts'));
  const graph = mutationPartitions().filter((row) => row.sources?.includes('src/governance/mastra-policy-graph.ts'));

  expect(engine).toHaveLength(1);
  expect(engine[0]).toMatchObject({
    name: 'main-mastra',
    environment: 'main',
    sources: ['src/orchestration/mastra-boundary.ts', 'src/orchestration/mastra-engine.ts'],
    tests: ['tests/runtime-config-yaml.test.ts', 'tests/smoke.test.ts', 'tests/zombies.test.ts'],
  });
  expect(graph).toHaveLength(1);
  expect(graph[0]).toMatchObject({
    name: 'bun-governance-and-public-contracts',
    environment: 'bun',
    sources: [
      'src/contracts/canonical-json-core.ts',
      'src/contracts/check-primitives.ts',
      'src/contracts/schema-registry.ts',
      'src/contracts/forward-controller-values.ts',
      'src/contracts/implementation-scope.ts',
      'src/contracts/predicate-primitives.ts',
      'src/governance/operation-policy.ts',
      'src/governance/policy-workflow.ts',
      'src/governance/mastra-policy-graph.ts',
    ],
    tests: [
      'tests/public-ingress-boundary.test.ts',
      'tests/envelopes-boundary.test.ts',
      'tests/forward-controller-values.test.ts',
      'tests/canonical-json-core.test.ts',
      'tests/check-primitives.unit.test.ts',
      'tests/schema-registry.test.ts',
      'tests/fuzz-public-ingress.test.ts',
      'tests/fuzz-envelopes.test.ts',
      'tests/governance-completeness.test.ts',
      'tests/edictum-workflow-completeness.test.ts',
      'tests/documentation-policy-transition.test.ts',
      'tests/implementation-scope.test.ts',
    ],
  });
});

test('retained SDK contours require bound SDK inputs before image reuse', async () => {
  const owners = mutationPartitions().filter((row) =>
    row.sources?.includes('src/contracts/terminal-owner-release-request.ts'),
  );

  expect(owners.map((row) => row.name)).toEqual(['bun-cli-run']);
  expect(owners[0]?.tests).toContain('tests/terminal-owner-release.test.ts');
  const partition = campaignPartition(owners[0]!);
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

test('contract and fuzz scenarios are selected by their source owners', () => {
  const active = mutationPartitions();
  const inventory = maintainedSourceInventory(path.resolve(import.meta.dirname, '..'));
  const assigned = new Set(active.flatMap(mutationPartitionSources));
  expect([...assigned].sort()).toEqual([...inventory.mutationSources].sort());
  const cli = active.find((row) => row.name === 'bun-cli-public-entrypoints');
  expect(cli?.sources).toContain('bin/instruction-sections.ts');
  expect(cli?.tests).toContain('tests/portable-instructions.test.ts');
  const validation = active.find((row) => row.name === 'bun-observed-validation');
  expect(validation?.sources).toContain('src/orchestration/observed-action-binding.ts');
  expect(validation?.tests).toContain('tests/observed-testing.test.ts');
  const assurance = active.find((row) => row.name === 'bun-final-assurance');
  expect(assurance?.tests).toContain('tests/writer-capture-receipt.test.ts');
  const config = active.find((row) => row.name === 'main-config');
  const publicIngress = active.find((row) => row.name === 'main-public-ingress');
  const envelopes = active.find((row) => row.name === 'main-envelopes');
  const cedar = active.find((row) => row.name === 'main-cedar');
  const hostState = active.find((row) => row.name === 'bun-host-state');
  expect(config?.tests).toContain('tests/fuzz-config.test.ts');
  expect(publicIngress).toMatchObject({
    sources: ['src/contracts/public-ingress.ts'],
    tests: [
      'tests/public-ingress-boundary.test.ts',
      'tests/fuzz-public-ingress.test.ts',
      'tests/public-ingress-error-fallback.test.ts',
    ],
  });
  expect(envelopes).toMatchObject({
    sources: ['src/contracts/envelopes.ts'],
    tests: ['tests/envelopes-boundary.test.ts', 'tests/fuzz-envelopes.test.ts', 'tests/zombies.test.ts'],
  });
  expect(cedar?.tests).toContain('tests/fuzz-authorization.test.ts');
  expect(hostState).toMatchObject({
    sources: [
      'src/host-state.ts',
      'src/host-state-types.ts',
      'src/trusted-host.ts',
      'src/research-journal-contract.ts',
      'src/contracts/work-state-schema.ts',
      'src/config/governance-payload-boundary.ts',
      'src/config/intake-payload-boundary.ts',
      'src/config/receipt-payload-boundary.ts',
      'src/config/repair-payload-boundary.ts',
      'src/config/task-source-payload-boundary.ts',
      'src/orchestration/host-state-error.ts',
      'src/orchestration/host-workflow-attempt.ts',
      'src/orchestration/maintenance-fence.ts',
    ],
    tests: [
      'tests/automatic-work-absorption.test.ts',
      'tests/automatic-work-admission-context.test.ts',
      'tests/automatic-work-admission-evidence.test.ts',
      'tests/automatic-work-admission-fixture.test.ts',
      'tests/automatic-work-consumer-recovery.test.ts',
      'tests/automatic-work-correction.test.ts',
      'tests/automatic-work-source-report.test.ts',
      'tests/automatic-work-source-writer.test.ts',
      'tests/automatic-work-state-repair.test.ts',
      'tests/bun/host-state-completed-source-report-recovery-frontier.test.ts',
      'tests/bun/host-state-completed-source-report-recovery.test.ts',
      'tests/bun/host-state-current-v1.test.ts',
      'tests/bun/host-state-expired-issued-source-report-recovery.test.ts',
      'tests/bun/host-state-session-producer.test.ts',
      'tests/bun/host-state.test.ts',
      'tests/bun/task-source-writer-report.test.ts',
      'tests/bun/terminal-assurance-atomic.test.ts',
      'tests/bun/terminal-assurance-authorized.test.ts',
      'tests/bun/terminal-assurance-evidence.test.ts',
      'tests/stopped-source-capture.test.ts',
    ],
  });
  expect(active.flatMap((row) => row.tests ?? [])).not.toContain('tests/fuzz.test.ts');
  expect(active.some((row) => row.name === 'main-contracts')).toBe(false);
  expect(mutationPartitions({ includeRetired: true }).find((row) => row.name === 'main-contracts')).toMatchObject({
    environment: 'retired',
    sources: ['src/contracts/public-ingress.ts', 'src/contracts/envelopes.ts'],
    tests: [
      'tests/public-ingress-boundary.test.ts',
      'tests/envelopes-boundary.test.ts',
      'tests/fuzz.test.ts',
      'tests/zombies.test.ts',
    ],
  });
  const owners = active.flatMap((row) => (row.sources ?? []).map((source) => [source, row.name] as const));
  expect(
    owners
      .filter(([source]) => ['src/contracts/public-ingress.ts', 'src/contracts/envelopes.ts'].includes(source))
      .sort(([left], [right]) => left.localeCompare(right)),
  ).toEqual([
    ['src/contracts/envelopes.ts', 'main-envelopes'],
    ['src/contracts/public-ingress.ts', 'main-public-ingress'],
  ]);
});
