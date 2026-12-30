import { parseArgs } from 'node:util';

export type MutationPartition = {
  name: string;
  environment?: string;
  sources?: string[];
  tests?: string[];
  intendedTests?: string[];
  report?: string;
  requireMutants?: boolean;
  requiredReportedSource?: string;
  archivedSelection?: { reportContour: string; registrySha256: readonly string[] };
};

/** Resolve the full declared Source set for both explicit and report-bound partitions. */
export function mutationPartitionSources(partition: MutationPartition): string[] {
  return [...(partition.sources ?? (partition.requiredReportedSource ? [partition.requiredReportedSource] : []))];
}

type MutationBatchPilotSelection = {
  partition: MutationPartition;
  batchSize: number;
  maxBatches: number | 'plan';
  admitComplete: boolean;
  diagnosticMutantId: string | undefined;
  diagnosticMutantIds: string[] | undefined;
  perTestCapture: 'diagnostic-v2' | undefined;
  isolatedWorkers: boolean;
  maximumWorkers?: number;
};

export function isRunnableMutationPartition(partition: MutationPartition): boolean {
  return (
    partition.environment !== 'static' &&
    partition.environment !== 'pending' &&
    Boolean(partition.report && partition.tests?.length && mutationPartitionSources(partition).length)
  );
}

export function requireRunnableMutationPartition(
  name: string | undefined,
  partitions: readonly MutationPartition[],
): MutationPartition {
  const matches = partitions.filter((partition) => partition.name === name);
  const partition = matches[0];

  if (matches.length !== 1 || !partition || !isRunnableMutationPartition(partition))
    throw new Error('Mutation pilot requires exactly one declared runnable partition.');

  return partition;
}

export function selectMutationBatchPilot(args: readonly string[], partitions: readonly MutationPartition[]) {
  const { values } = parseArgs({
    args: [...args],
    options: {
      contour: { type: 'string' },
      'batch-size': { type: 'string', default: '16' },
      'max-batches': { type: 'string', multiple: true },
      'admit-complete': { type: 'boolean', default: false },
      'diagnostic-mutant-id': { type: 'string' },
      'diagnostic-mutant-ids': { type: 'string' },
      'capture-per-test-diagnostic': { type: 'boolean', default: false },
      'isolated-workers': { type: 'boolean', default: false },
      workers: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });

  const finite = (raw: string | undefined) => {
    const number = Number(raw);

    if (!Number.isSafeInteger(number) || number < 1 || number > 128 || String(number) !== raw)
      throw new Error('Mutation batch bounds must be integers from1 through128.');

    return number;
  };

  const partition = requireRunnableMutationPartition(values.contour, partitions);

  if (partition.environment !== 'main' && partition.environment !== 'bun')
    throw new Error('Native mutation batch pilot currently supports main and Bun contours only.');
  const batchSize = finite(values['batch-size']);
  const admitComplete = values['admit-complete'] === true;
  const limits = values['max-batches'] ?? ['1'];

  if (limits.length !== 1) throw new Error('Supply --max-batches only once.');
  const maxBatches = admitComplete && limits[0] === 'plan' ? 'plan' : finite(limits[0]);
  const diagnosticMutantId = values['diagnostic-mutant-id'];
  const diagnosticMutantIds = values['diagnostic-mutant-ids']?.split(',');
  const perTestCapture = values['capture-per-test-diagnostic'] === true ? ('diagnostic-v2' as const) : undefined;
  const isolatedWorkers = values['isolated-workers'] === true;

  if (values.workers !== undefined && (!isolatedWorkers || !['2', '4'].includes(values.workers)))
    throw new Error('Worker count requires isolated workers and must be exactly 2 or 4.');

  if (
    isolatedWorkers &&
    (perTestCapture !== undefined ||
      diagnosticMutantId !== undefined ||
      diagnosticMutantIds !== undefined ||
      ![
        'bun-project-upgrade-existing-storage-image',
        'bun-fs-safe-attestation',
        'main-envelopes',
        'bun-service-operation-custody',
        'bun-runtime-initialization',
        'bun-project-upgrade-storage-admission',
      ].includes(partition.name))
  )
    throw new Error(
      'Isolated workers require a reviewed contour, without capture or ID selectors. Complete admission still requires the full current universe and unchanged native proof gates.',
    );

  if (partition.name === 'bun-project-upgrade-storage-admission' && values.workers === '4')
    throw new Error('Storage admission isolated workers are bounded to two workers.');

  if (perTestCapture !== undefined && admitComplete)
    throw new Error('Per-test diagnostic capture cannot use complete admission.');

  if (perTestCapture !== undefined && (diagnosticMutantId !== undefined || diagnosticMutantIds !== undefined))
    throw new Error('Per-test diagnostic capture runs only the complete baseline, without mutant selection.');

  if (
    diagnosticMutantId !== undefined &&
    (!diagnosticMutantId || diagnosticMutantId.length > 200 || batchSize !== 1 || maxBatches !== 1 || admitComplete)
  )
    throw new Error('Targeted diagnostics require one mutant, one batch and no complete admission.');

  if (
    diagnosticMutantIds !== undefined &&
    (diagnosticMutantId !== undefined || batchSize !== 1 || maxBatches !== 1 || admitComplete)
  )
    throw new Error(
      'Targeted diagnostic sets require 1 through 32 unique IDs, singleton batches and no complete admission.',
    );

  if (diagnosticMutantIds !== undefined) nativeDiagnosticIdSet(diagnosticMutantIds);

  const selection: MutationBatchPilotSelection = {
    partition,
    batchSize,
    maxBatches,
    admitComplete,
    diagnosticMutantId,
    diagnosticMutantIds,
    perTestCapture,
    isolatedWorkers,
  };

  if (values.workers !== undefined) Object.assign(selection, { maximumWorkers: Number(values.workers) });

  return selection;
}

/** Shared token validation for CLI requests and defensive generated-plan resolution. */
export function nativeDiagnosticIdSet(diagnosticMutantIds: readonly string[]): Set<string> {
  if (diagnosticMutantIds.length < 1 || diagnosticMutantIds.length > 32)
    throw new Error('Targeted diagnostic sets require 1 through 32 IDs.');
  const wanted = new Set(diagnosticMutantIds);

  if (wanted.size !== diagnosticMutantIds.length || diagnosticMutantIds.some((id) => !id || id.length > 200))
    throw new Error('Targeted diagnostic set IDs must be unique nonempty tokens up to 200 characters.');

  return wanted;
}

export const installerContour = {
  name: 'bun-cli-installer',
  source: 'bin/install.ts',
  test: 'tests/install-toolchain.test.ts',
} as const;

const maintainedFuzzFiles = {
  'main-public-ingress': 'tests/fuzz-public-ingress.test.ts',
  'main-config': 'tests/fuzz-config.test.ts',
  'main-envelopes': 'tests/fuzz-envelopes.test.ts',
  'main-cedar': 'tests/fuzz-authorization.test.ts',
  [installerContour.name]: 'tests/fuzz-install-toolchain.test.ts',
} as const;

export function maintainedFuzzSelections() {
  const partitions = new Map(mutationPartitions().map((partition) => [partition.name, partition]));

  return Object.entries(maintainedFuzzFiles).map(([contour, test]) => {
    const partition = partitions.get(contour);

    if (!partition) throw new Error('Missing maintained fuzz contour: ' + contour);

    return {
      mode: 'focused-diagnostic' as const,
      contour,
      sources: mutationPartitionSources(partition),
      tests: [test],
    };
  });
}

export const hostStateContour = {
  name: 'bun-host-state',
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
} as const;

// Registry bytes attested by the retained reports, indexed by their Git references.
const archivedRegistry = {
  '450bae06': '9cbc56cb292c039e0b1ef990eda13e908dc23d2d4905c531d439d5f6f56cb1dc',
  '6feac496': 'd91ee46a01e01296eb52fe1a2a8d9cd3b1c229eec79b7e38513e3f3d31c0c06a',
  b7387582: '1208186ac2f4db19f91811e675ebf54223aed63bb4a0bdcebe889ada1a52ba2b',
  e8134861: '42bb85abe709227851f696d65722dbcd6b077db7aa36d752fdde67eec697782b',
} as const;

/** Single partition owner; reading it performs no inventory, hashing or execution. */
export function mutationPartitions(options: { includeRetired?: boolean } = {}): MutationPartition[] {
  const releaseSources = [
    'bin/local-release-artifacts.ts',
    'bin/release-preparation.ts',
    'bin/repair-delivered-work-continuation.ts',
    'bin/repair-native-delivery-evidence.ts',
    'bin/repair-release-retarget.ts',
    'bin/standalone-resources.ts',
    'bin/standalone.ts',
    'src/config/local-release-artifacts-boundary.ts',
    'src/config/native-delivery-evidence-boundary.ts',
    'src/config/repair-release-retarget-boundary.ts',
  ];

  const releaseTests = [
    'tests/development-controller.test.ts',
    'tests/native-delivery-evidence-repair.test.ts',
    'tests/release-retarget-state.test.ts',
    'tests/version-policy.test.ts',
    'tests/release-preparation.test.ts',
    'tests/standalone.test.ts',
    'tests/delivered-work-continuation.test.ts',
  ];

  const initSources = [
    'bin/init-cli-input.ts',
    'bin/init-core.ts',
    'bin/init-product-input.ts',
    'bin/init-prompt.ts',
    'bin/init-terminal.ts',
    'bin/init.ts',
    'src/config/product-model.ts',
  ];

  const originalInitTests = [
    'tests/initialization.test.ts',
    'tests/init-entrypoint-v8.test.ts',
    'tests/init-product-model-cli.test.ts',
    'tests/init-product-model-input.test.ts',
    'tests/init-product-model-prompt.test.ts',
    'tests/init-product-model-terminal.test.ts',
    'tests/product-model.test.ts',
  ];

  const mainSlices: MutationPartition[] = [
    {
      name: 'main-runtime-core',
      sources: ['src/runtime-kernel.ts'],
      tests: [
        'tests/runtime-kernel-boundary.test.ts',
        'tests/runtime-kernel-composition.test.ts',
        'tests/configured-workflow.test.ts',
        'tests/smoke.test.ts',
        'tests/interrupted-source-retirement.test.ts',
      ],
    },
    {
      name: 'main-runtime-timing',
      sources: ['src/runtime-timing.ts'],
      tests: ['tests/runtime-timing-boundary.test.ts', 'tests/runtime-kernel-composition.test.ts'],
    },
    {
      name: 'main-config',
      sources: [
        'src/config/runtime-config.ts',
        'src/config/runtime-config-model.ts',
        'src/config/runtime-package-access.ts',
        'src/config/project-context.ts',
        'src/config/config-json-snapshot-boundary.ts',
        'src/config/runtime-config-error-boundary.ts',
      ],
      tests: [
        'tests/runtime-package-layout.test.ts',
        'tests/project-context-boundary.test.ts',
        maintainedFuzzFiles['main-config'],
        'tests/runtime-config-repair-boundary.test.ts',
        'tests/runtime-config-yaml.test.ts',
      ],
    },
    {
      name: 'main-host',
      sources: ['src/config/host-capability.ts'],
      tests: ['tests/host-capability-boundary.test.ts'],
    },
    {
      name: 'main-public-ingress',
      sources: ['src/contracts/public-ingress.ts'],
      tests: [
        'tests/public-ingress-boundary.test.ts',
        maintainedFuzzFiles['main-public-ingress'],
        'tests/public-ingress-error-fallback.test.ts',
      ],
    },
    {
      name: 'main-envelopes',
      sources: ['src/contracts/envelopes.ts'],
      tests: ['tests/envelopes-boundary.test.ts', maintainedFuzzFiles['main-envelopes'], 'tests/zombies.test.ts'],
    },
    {
      name: 'main-cedar',
      sources: ['src/authorization/cedar-boundary.ts'],
      tests: ['tests/cedar-validation.test.ts', 'tests/envelopes-boundary.test.ts', maintainedFuzzFiles['main-cedar']],
    },
    {
      name: 'main-governance-validation',
      sources: [
        'src/governance/edictum-boundary.ts',
        'src/governance/operation-reservation-contract.ts',
        'src/governance/workflow-approval-consumption-contract.ts',
      ],
      tests: [
        'tests/workflow-approval-consumption-contract.test.ts',
        'tests/governance-completeness.test.ts',
        'tests/edictum-workflow-completeness.test.ts',
        'tests/smoke.test.ts',
      ],
    },
    {
      name: 'main-mastra',
      sources: ['src/orchestration/mastra-boundary.ts', 'src/orchestration/mastra-engine.ts'],
      tests: ['tests/runtime-config-yaml.test.ts', 'tests/smoke.test.ts', 'tests/zombies.test.ts'],
    },
    {
      name: 'main-exports',
      environment: 'static',
      sources: ['src/index.ts', 'src/config/index.ts'],
    },
  ];

  const partitions: MutationPartition[] = [
    ...mainSlices.flatMap((slice) =>
      slice.environment !== 'static'
        ? [
            {
              ...slice,
              environment: 'main',
              report: slice.name + '.json',
            },
          ]
        : [],
    ),
    ...mainSlices.filter((slice) => slice.environment === 'static'),
    {
      name: 'bun-fs-safe-attestation',
      environment: 'bun',
      sources: ['src/config/fs-safe-attestation.ts'],
      tests: ['tests/fs-safe-attestation.test.ts'],
      report: 'mutation-bun-fs-safe-attestation.json',
    },
    {
      name: 'bun-safe-repository-seams',
      environment: 'bun',
      sources: [
        'src/config/deferred-attestation.ts',
        'src/config/safe-repository-decision-core.ts',
        'src/config/target-critical-section.ts',
      ],
      tests: [
        'tests/deferred-attestation.test.ts',
        'tests/safe-repository-decision-core.test.ts',
        'tests/target-critical-section.test.ts',
      ],
      report: 'mutation-bun-safe-repository-seams.json',
    },
    {
      name: 'bun-service-operation-custody',
      environment: 'bun',
      sources: ['src/config/service-operation-custody.ts', 'src/config/service-operation-launch-capability.ts'],
      tests: [
        'tests/bun/service-operation-launch-capability.test.ts',
        'tests/bun/service-operation-launch-predicates.test.ts',
        'tests/bun/service-operation-handoff.test.ts',
      ],
      report: 'mutation-bun-service-operation-custody.json',
    },
    {
      name: 'bun-task-source-resource-transition',
      environment: 'bun',
      sources: ['src/orchestration/task-source-resource-transition.ts'],
      tests: ['tests/bun/task-source-resource-transition.test.ts'],
      report: 'mutation-bun-task-source-resource-transition.json',
    },
    {
      name: hostStateContour.name,
      environment: 'bun',
      sources: [...hostStateContour.sources],
      tests: [...hostStateContour.tests],
      report: 'mutation-bun-host-state.json',
    },
    {
      name: 'bun-session-handoff-v2',
      environment: 'bun',
      sources: [
        'src/orchestration/local-source-authorization-reference.ts',
        'src/orchestration/persistent-session-handoff.ts',
        'src/orchestration/session-handoff.ts',
        'src/orchestration/workflow-plan.ts',
      ],
      tests: ['tests/session-handoff.test.ts', 'tests/bun/persistent-session-handoff.test.ts'],
      report: 'mutation-bun-session-handoff-v2.json',
    },
    {
      name: 'bun-runtime-facade',
      environment: 'bun',
      sources: ['src/lifecycle/runtime-facade.ts'],
      tests: ['tests/runtime-facade-boundary.test.ts'],
      report: 'mutation-bun-runtime-facade.json',
    },
    {
      name: 'bun-lifecycle-state',
      environment: 'bun',
      sources: ['src/lifecycle/lifecycle-state.ts'],
      tests: ['tests/bun/lifecycle-state.test.ts'],
      report: 'mutation-bun-lifecycle-state.json',
    },
    {
      name: 'bun-final-assurance',
      environment: 'bun',
      sources: [
        'src/orchestration/corrective-authority.ts',
        'src/orchestration/final-assurance.ts',
        'src/orchestration/ordinary-terminal-engine.ts',
        'src/orchestration/stopped-source-inventory.ts',
        'src/orchestration/terminal-assurance-evidence.ts',
        'src/orchestration/work-session-binding.ts',
      ],
      tests: [
        'tests/final-assurance.test.ts',
        'tests/final-assurance-public.test.ts',
        'tests/bun/terminal-assurance-evidence.test.ts',
        'tests/writer-capture-receipt.test.ts',
      ],
      report: 'mutation-bun-final-assurance.json',
    },
    {
      name: 'bun-runtime-initialization',
      environment: 'bun',
      sources: ['src/runtime-initialization.ts', 'src/workspace-identity.ts'],
      tests: ['tests/bun/runtime-initialization.test.ts'],
      report: 'mutation-bun-runtime-initialization.json',
    },
    {
      name: 'bun-development-controller',
      environment: 'bun',
      sources: ['bin/development-controller.ts'],
      tests: ['tests/development-controller.test.ts'],
      report: 'mutation-bun-development-controller.json',
    },
    {
      name: 'bun-cli-public-entrypoints',
      environment: 'bun',
      sources: ['bin/instruction-sections.ts', 'bin/repair-work-state.ts', 'bin/scope.ts', 'bin/vida-agent.ts'],
      tests: [
        'tests/portable-instructions.test.ts',
        'tests/scope-help-parity.test.ts',
        'tests/scoped-source-snapshot.test.ts',
        'tests/run-entrypoint.test.ts',
        'tests/run-entrypoint-cli-main.test.ts',
        'tests/run-entrypoint-ordinary.test.ts',
        'tests/run-entrypoint-mutation.test.ts',
        'tests/run-entrypoint-mutation-frontier.test.ts',
        'tests/run-entrypoint-mutation-intake.test.ts',
        'tests/run-entrypoint-mutation-refusals.test.ts',
        'tests/automatic-work-absorption.test.ts',
        'tests/automatic-work-admission-context.test.ts',
        'tests/automatic-work-admission-evidence.test.ts',
        'tests/automatic-work-admission-fixture.test.ts',
        'tests/automatic-work-consumer-recovery.test.ts',
        'tests/automatic-work-correction.test.ts',
        'tests/automatic-work-source-report.test.ts',
        'tests/automatic-work-source-writer.test.ts',
        'tests/automatic-work-state-repair.test.ts',
        'tests/admitted-runtime-canonical-intake.test.ts',
      ],
      report: 'mutation-bun-cli-public-entrypoints.json',
    },
    {
      name: 'bun-work-items',
      environment: 'bun',
      sources: ['bin/work-item.ts', 'src/work-items/catalog.ts', 'src/work-items/key.ts', 'src/work-items/store.ts'],
      tests: [
        'tests/work-item-cli.test.ts',
        'tests/local-work-item-fixture-custody.test.ts',
        'tests/local-work-item-hardening.test.ts',
        'tests/local-work-item-recovery.test.ts',
        'tests/local-work-item-store.test.ts',
        'tests/work-item-catalog.test.ts',
      ],
      report: 'mutation-bun-work-items.json',
    },
    {
      name: 'bun-cli-toolchain',
      environment: 'bun',
      sources: ['bin/bun.ts'],
      tests: ['tests/bun-toolchain.test.ts', 'tests/bun-cache-routing.test.ts'],
      report: 'mutation-bun-cli-toolchain.json',
    },
    {
      name: 'bun-cli-init',
      environment: 'bun',
      sources: initSources,
      tests: [
        ...originalInitTests,
        'tests/initialization-reconciliation.test.ts',
        'tests/initialization-refusals.test.ts',
        'tests/initialization-projects.test.ts',
        'tests/initialization-runtime-binding.test.ts',
        'tests/prepared-initialization-admission.test.ts',
        'tests/consumer-configuration-plan.test.ts',
        'tests/consumer-configuration-operation.test.ts',
      ],
      report: 'mutation-bun-cli-init.json',
    },
    {
      name: 'bun-clean-initialization',
      environment: 'bun',
      sources: [
        'bin/clean-init.ts',
        'bin/consumer-clean-initialization-capture.ts',
        'bin/consumer-clean-initialization-operation.ts',
        'bin/consumer-clean-initialization-v2.ts',
        'src/config/clean-initialization-admission.ts',
      ],
      tests: [
        'tests/clean-initialization-admission.test.ts',
        'tests/clean-initialization-cli.test.ts',
        'tests/clean-initialization-fence.test.ts',
        'tests/consumer-clean-initialization-apply.test.ts',
        'tests/consumer-clean-initialization-capture.test.ts',
        'tests/consumer-clean-initialization-drift.test.ts',
        'tests/consumer-clean-initialization-publication.test.ts',
        'tests/consumer-clean-initialization-reacquisition.test.ts',
        'tests/consumer-clean-initialization-recovery.test.ts',
        'tests/consumer-clean-journal-v2.test.ts',
        'tests/prepared-initialization-admission.test.ts',
      ],
      report: 'mutation-bun-clean-initialization.json',
    },
    {
      name: 'bun-consumer-configuration',
      environment: 'bun',
      sources: [
        'bin/configure.ts',
        'bin/consumer-configuration-operation.ts',
        'bin/consumer-configuration-validation.ts',
        'bin/consumer-project-relocation.ts',
        'bin/init-configuration.ts',
      ],
      tests: [
        'tests/configure-cli.test.ts',
        'tests/consumer-configuration-admission.test.ts',
        'tests/consumer-configuration-archive-recovery.test.ts',
        'tests/consumer-configuration-journal.test.ts',
        'tests/consumer-configuration-operation.test.ts',
        'tests/consumer-configuration-plan.test.ts',
        'tests/consumer-configuration-relocation-recovery.test.ts',
        'tests/consumer-project-relocation.test.ts',
        'tests/consumer-relocation-effects.test.ts',
      ],
      report: 'mutation-bun-consumer-configuration.json',
    },
    {
      name: 'bun-cli-run',
      environment: 'bun',
      sources: [
        'bin/run.ts',
        'bin/run-request-fields.ts',
        'src/contracts/terminal-owner-release-request.ts',
        'src/config/run-boundary.ts',
        'src/contracts/run-historical-release-guards.ts',
        'src/contracts/run-readonly-release-guards.ts',
        'src/contracts/run-recovery-guards.ts',
        'src/contracts/run-stage-predicates.ts',
        'src/contracts/run-state-guards.ts',
        'src/documentation/forward-journal.ts',
      ],
      tests: [
        'tests/run-entrypoint.test.ts',
        'tests/run-entrypoint-cli-main.test.ts',
        'tests/run-entrypoint-ordinary.test.ts',
        'tests/run-entrypoint-mutation.test.ts',
        'tests/run-entrypoint-mutation-frontier.test.ts',
        'tests/run-entrypoint-mutation-intake.test.ts',
        'tests/run-entrypoint-mutation-refusals.test.ts',
        'tests/terminal-owner-release.test.ts',
        'tests/bun-cache-routing.test.ts',
      ],
      report: 'mutation-bun-cli-run.json',
    },
    {
      name: 'bun-doc-clear',
      environment: 'bun',
      sources: [
        'src/documentation/clear.ts',
        'src/config/policy.ts',
        'src/documentation/clear-checkpoint-validator.ts',
        'bin/documentation-clear.ts',
      ],
      tests: [
        'tests/documentation-clear.test.ts',
        'tests/documentation-transition-proof.test.ts',
        'tests/documentation-clear-boundary.test.ts',
      ],
      report: 'mutation-bun-doc-clear.json',
    },
    {
      name: 'bun-observed-validation',
      environment: 'bun',
      sources: [
        'src/orchestration/admitted-development-packet.ts',
        'src/contracts/acceptance-manifest-schema.ts',
        'src/orchestration/admitted-implementation-result.ts',
        'src/orchestration/observed-action-binding.ts',
        'src/orchestration/observed-validation.ts',
        'src/orchestration/observed-verdicts.ts',
        'src/orchestration/observed-evidence-references.ts',
        'src/orchestration/observed-receipt-evidence.ts',
        'src/orchestration/scoped-source-snapshot.ts',
        'src/orchestration/scoped-source-snapshot-comparison.ts',
      ],
      tests: [
        'tests/admitted-development-packet.test.ts',
        'tests/admitted-packet-stages.test.ts',
        'tests/acceptance-manifest-schema.test.ts',
        'tests/observed-validation.test.ts',
        'tests/observed-testing.test.ts',
        'tests/scoped-source-snapshot.test.ts',
        'tests/stable-source-read.test.ts',
      ],
      report: 'mutation-bun-observed-validation.json',
    },
    {
      name: 'bun-observed-research',
      environment: 'bun',
      sources: [
        'src/orchestration/observed-research-activation.ts',
        'src/orchestration/observed-research-artifact.ts',
        'src/orchestration/observed-research-binding.ts',
        'src/orchestration/observed-research-result.ts',
        'src/orchestration/observed-synthesis-result.ts',
        'src/research-decision.ts',
        'src/research-source-catalog.ts',
      ],
      tests: [
        'tests/observed-research-result.test.ts',
        'tests/research-decision-record-validation.test.ts',
        'tests/research-source-catalog.test.ts',
        'tests/paused-replacement-entrypoint.test.ts',
        'tests/repair-cli-behavior.test.ts',
      ],
      report: 'mutation-bun-observed-research.json',
    },
    {
      name: 'main-local-entrypoint',
      environment: 'main',
      sources: [
        'src/orchestration/admitted-session-execution.ts',
        'src/orchestration/configured-context.ts',
        'src/orchestration/inspect-local-session.ts',
        'src/orchestration/local-session-reconciliation.ts',
        'src/orchestration/local-source-authorization.ts',
        'src/orchestration/local-work-admission.ts',
        'src/orchestration/mastra-session-bridge.ts',
        'src/orchestration/observed-delivery.ts',
        'src/orchestration/observed-testing.ts',
        'src/orchestration/resume-paused-local-work.ts',
        'src/orchestration/staged-runtime-witness.ts',
        'src/orchestration/suspend-local-work.ts',
      ],
      tests: [
        'tests/session-bridge-contract.test.ts',
        'tests/configured-context.test.ts',
        'tests/run-entrypoint.test.ts',
        'tests/run-entrypoint-cli-main.test.ts',
        'tests/run-entrypoint-ordinary.test.ts',
        'tests/paused-replacement-entrypoint.test.ts',
        'tests/staged-runtime-witness.test.ts',
      ],
      report: 'mutation-main-local-entrypoint.json',
    },
    {
      name: 'bun-dispatch-repair',
      environment: 'bun',
      sources: [
        'bin/reconcile-artifacts.ts',
        'bin/reconcile-readonly-dispatch.ts',
        'bin/read-only-dispatch-repair.ts',
        'src/orchestration/read-only-dispatch-repair.ts',
      ],
      tests: [
        'tests/reconcile-readonly-dispatch.test.ts',
        'tests/read-only-dispatch-repair.test.ts',
        'tests/paused-replacement-entrypoint.test.ts',
        'tests/repair-cli-behavior.test.ts',
      ],
      report: 'mutation-bun-dispatch-repair.json',
    },
    {
      name: 'bun-runtime-code-rebind',
      environment: 'bun',
      sources: [
        'bin/runtime-code-rebind.ts',
        'bin/forward-review-proof.ts',
        'src/config/runtime-code-rebind-boundary.ts',
      ],
      tests: ['tests/paused-replacement-entrypoint.test.ts'],
      report: 'mutation-bun-runtime-code-rebind.json',
    },
    {
      name: 'bun-specialized-repair',
      environment: 'bun',
      sources: [
        'bin/reconcile-synthesis-qualification.ts',
        'bin/synthesis-observation-correction.ts',
        'bin/repair-research-records.ts',
      ],
      tests: ['tests/repair-cli-behavior.test.ts'],
      report: 'mutation-bun-specialized-repair.json',
    },
    {
      name: 'bun-runtime-config-rebind',
      environment: 'bun',
      // The rebind fence binding is the operation's shared mapping; this
      // contour's tests execute the rebind path that derives it.
      sources: [
        'bin/runtime-config-rebind.ts',
        'src/config/runtime-config-rebind-boundary.ts',
        'src/orchestration/rebind-fence-binding.ts',
      ],
      tests: [
        'tests/runtime-config-rebind.test.ts',
        'tests/runtime-config-rebind-delivery.test.ts',
        'tests/runtime-config-rebind-limits.test.ts',
        'tests/runtime-config-rebind-source.test.ts',
      ],
      report: 'mutation-bun-runtime-config-rebind.json',
    },
    {
      name: 'bun-documentation-policy-transition',
      environment: 'bun',
      sources: [
        'bin/documentation-policy-transition.ts',
        'src/documentation/policy-transition.ts',
        'src/documentation/transition-proof.ts',
      ],
      tests: ['tests/documentation-policy-transition.test.ts', 'tests/documentation-transition-proof.test.ts'],
      report: 'mutation-bun-documentation-policy-transition.json',
    },
    {
      name: 'bun-forward-candidate-admission',
      environment: 'bun',
      sources: [
        'bin/forward-candidate-admission.ts',
        'bin/fs-safe-native-import-boundary.ts',
        'bin/runtime-import-bindings.ts',
        'bin/module-directory-anchors.ts',
        'bin/module-url-resource-shape.ts',
      ],
      tests: ['tests/forward-candidate-admission.test.ts', 'tests/forward-candidate-authority.test.ts'],
      report: 'mutation-bun-forward-candidate-admission.json',
    },
    {
      name: 'bun-completed-readonly-capture',
      environment: 'bun',
      sources: ['bin/capture-completed-readonly.ts'],
      // Portable selector proves unadmitted-source denial only. Full capture/CAS
      // behavior is a repository integration lane; mutation completeness is open.
      tests: ['tests/completed-readonly-capture.test.ts'],
      report: 'mutation-bun-completed-readonly-capture.json',
    },
    {
      name: 'bun-cli-routing-contracts',
      environment: 'bun',
      sources: [
        'bin/cli-command-contracts.ts',
        'bin/cli-metadata.ts',
        'bin/cli-error-properties.ts',
        'bin/project-mapping-contract.ts',
        'bin/reconcile-cli-contracts.ts',
        'bin/run-cli-options.ts',
        'bin/workspace-database-cli.ts',
      ],
      tests: [
        'tests/project-mapping-contract.test.ts',
        'tests/cli-error-properties.test.ts',
        'tests/scope-help-parity.test.ts',
        'tests/run-cli-main.test.ts',
        'tests/run-entrypoint.test.ts',
        'tests/run-entrypoint-cli-main.test.ts',
        'tests/run-entrypoint-ordinary.test.ts',
        'tests/run-entrypoint-mutation.test.ts',
        'tests/run-entrypoint-mutation-frontier.test.ts',
        'tests/run-entrypoint-mutation-intake.test.ts',
        'tests/run-entrypoint-mutation-refusals.test.ts',
        'tests/project-context-boundary.test.ts',
        'tests/initialization.test.ts',
        'tests/initialization-reconciliation.test.ts',
        'tests/initialization-refusals.test.ts',
        'tests/initialization-projects.test.ts',
      ],
      report: 'mutation-bun-cli-routing-contracts.json',
    },
    {
      name: 'bun-project-configuration-lifecycle',
      environment: 'bun',
      sources: [
        'src/config/host-persisted-row.ts',
        'src/config/initialization-record.ts',
        'src/config/project-activation.ts',
        'src/config/project-configuration.ts',
        'src/config/project-configuration-rebind.ts',
        'src/config/project-configuration-compose-boundary.ts',
        'src/config/project-configuration-input-boundary.ts',
        'src/config/project-initialization-binding.ts',
        'src/config/project-initialization-record.ts',
        'src/config/project-layout.ts',
        'src/config/project-paths.ts',
        'src/config/runtime-initialization-receipt-validation.ts',
        'src/config/storage-read-admission.ts',
        'src/config/workspace-database-raw.ts',
        'src/config/workspace-database.ts',
      ],
      tests: [
        'tests/initialization.test.ts',
        'tests/initialization-reconciliation.test.ts',
        'tests/initialization-refusals.test.ts',
        'tests/initialization-projects.test.ts',
        'tests/project-context-boundary.test.ts',
        'tests/bun/runtime-initialization.test.ts',
        'tests/bun/host-state.test.ts',
        'tests/bun/host-state-completed-source-report-recovery.test.ts',
        'tests/bun/host-state-completed-source-report-recovery-frontier.test.ts',
        'tests/bun/host-state-expired-issued-source-report-recovery.test.ts',
        'tests/bun/host-state-session-producer.test.ts',
        'tests/bun/host-state-current-v1.test.ts',
        'tests/audit-partial-init.test.ts',
        'tests/project-configuration-rebind-binding.test.ts',
      ],
      report: 'mutation-bun-project-configuration-lifecycle.json',
    },
    {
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
      report: 'mutation-bun-governance-and-public-contracts.json',
    },
    {
      name: 'bun-host-ledger-rollover',
      environment: 'bun',
      sources: ['src/config/host-ledger-archive.ts', 'src/config/host-ledger-rollover-schema.ts'],
      tests: ['tests/host-ledger-archive.test.ts', 'tests/host-ledger-rollover-rehearsal.test.ts'],
      report: 'mutation-bun-host-ledger-rollover.json',
    },
    {
      name: 'bun-project-upgrade-lifecycle',
      environment: 'bun',
      sources: [
        'src/config/project-upgrade-artifacts.ts',
        'src/config/project-upgrade-storage.ts',
        'src/config/project-upgrade.ts',
      ],
      tests: [
        'tests/runtime-config-repair-boundary.test.ts',
        'tests/consumer-configuration-admission.test.ts',
        'tests/bun/runtime-initialization.test.ts',
      ],
      report: 'mutation-bun-project-upgrade-lifecycle.json',
    },
    {
      name: 'bun-project-upgrade-existing-storage-image',
      environment: 'bun',
      sources: ['src/config/project-upgrade-existing-storage.ts'],
      tests: ['tests/project-upgrade-existing-storage.test.ts'],
      report: 'mutation-bun-project-upgrade-existing-storage-image.json',
    },
    {
      name: 'bun-orchestration-recovery-contracts',
      environment: 'bun',
      sources: [
        'bin/continue-initial-source.ts',
        'bin/historical-normalization-resume.ts',
        'bin/historical-terminal-synthesis-capture.ts',
        'bin/qualified-runtime-code-continuation.ts',
        'bin/recover-completed-source-report.ts',
        'bin/recover-failed-prewriter-owner.ts',
        'bin/recover-issued-source-report.ts',
        'bin/recovery-request-fields.ts',
        'bin/transition-failed-prewriter.ts',
        'src/orchestration/bun-sqlite-client.ts',
        'src/orchestration/completed-source-journal.ts',
        'src/orchestration/completed-source-report-recovery.ts',
        'src/orchestration/corrective-execution-contract.ts',
        'src/orchestration/delivered-work-continuation-repair.ts',
        'src/orchestration/delivered-work-continuation.ts',
        'src/orchestration/expired-issued-source-report-recovery.ts',
        'src/orchestration/failed-prewriter-recovery.ts',
        'src/orchestration/failed-prewriter-transition.ts',
        'src/orchestration/initial-source-continuation.ts',
        'src/orchestration/initial-source-envelope-schema.ts',
        'src/orchestration/initial-source-frontier-code-rebind.ts',
        'src/orchestration/initial-source-receipt-schemas.ts',
        'src/orchestration/initial-source-receipt-validation.ts',
        'src/orchestration/initial-source-state-schemas.ts',
        'src/orchestration/mastra-session-bridge-contract.ts',
        'src/orchestration/mastra-session-ledger-codec-fields.ts',
        'src/orchestration/mastra-session-ledger-codec-items.ts',
        'src/orchestration/mastra-session-ledger-codec-primitives.ts',
        'src/orchestration/mastra-session-ledger-codec.ts',
        'src/orchestration/mastra-session-ledger.ts',
        'src/orchestration/qualified-runtime-code-continuation.ts',
        'src/orchestration/runtime-code-rebind-contract.ts',
        'src/orchestration/session-engine-snapshot.ts',
        'src/orchestration/workflow-session-reservation-contract.ts',
      ],
      tests: [
        'tests/completed-source-report-recovery-cli.test.ts',
        'tests/recover-issued-source-report-cli.test.ts',
        'tests/bun-sqlite-client.test.ts',
        'tests/session-bridge-contract.test.ts',
        'tests/initial-source-continuation-recovery-none.test.ts',
        'tests/initial-source-continuation-recovery-guards.test.ts',
        'tests/initial-source-continuation-recovery-tail.test.ts',
        'tests/initial-source-continuation-denials.test.ts',
        'tests/delivered-work-continuation.test.ts',
        'tests/bun/ordinary-prewriter-recovery.test.ts',
        'tests/historical-terminal-synthesis-capture.test.ts',
        'tests/historical-normalization-resume.test.ts',
        'tests/session-engine-frontier.test.ts',
        'tests/mastra-continuation-bridge.test.ts',
        'tests/mastra-ledger-codec.property.test.ts',
      ],
      report: 'mutation-bun-orchestration-recovery-contracts.json',
    },
    {
      name: installerContour.name,
      environment: 'bun',
      sources: [installerContour.source],
      tests: [installerContour.test],
      report: 'mutation-bun-cli-installer.json',
    },
    {
      name: 'bun-cli-release',
      environment: 'bun',
      sources: releaseSources,
      tests: releaseTests,
      report: 'mutation-bun-cli-release.json',
    },
    {
      name: 'bun-controller-observation',
      environment: 'bun',
      sources: ['bin/development-controller-observation.ts'],
      tests: ['tests/development-controller-observation.test.ts', 'tests/development-controller.test.ts'],
      report: 'mutation-bun-controller-observation.json',
    },
    {
      name: 'bun-source-preflight-and-task-binding',
      environment: 'bun',
      sources: [
        'src/orchestration/historical-corrective-rebind.ts',
        'src/orchestration/source-preflight-operations.ts',
        'src/orchestration/source-preflight.ts',
        'src/orchestration/task-source-binding-operations.ts',
        'src/orchestration/task-source-binding.ts',
      ],
      tests: [
        'tests/source-preflight-producer.test.ts',
        'tests/source-preflight.test.ts',
        'tests/task-source-binding-operations.test.ts',
        'tests/bun/task-source-binding.test.ts',
      ],
      report: 'mutation-bun-source-preflight-and-task-binding.json',
    },
    {
      name: 'execution-catalog-task1-structural',
      environment: 'bun',
      sources: [
        'src/config/execution-catalog.ts',
        'src/config/execution-routing.ts',
        'src/orchestration/test-plan.ts',
        'src/orchestration/workflow-obligations.ts',
      ],
      tests: [
        'tests/execution-catalog-compiler-gates.test.ts',
        'tests/execution-catalog-compiler.test.ts',
        'tests/execution-catalog-contract.test.ts',
        'tests/workflow-plan-contract.test.ts',
      ],
      report: 'mutation-execution-catalog-task1-structural.json',
    },
    {
      name: 'linux',
      environment: 'linux',
      requiredReportedSource: 'src/config/safe-repository-access.ts',
      tests: [
        'tests/safe-repository-linux-simulation.test.ts',
        'tests/ancestor-read-efficiency.test.ts',
        'tests/lock-payload-custody.test.ts',
        'tests/reclaim-guard-native.test.ts',
        'tests/reclaim-guard-restoration.test.ts',
        'tests/reclaim-quarantine-contention.test.ts',
        'tests/safe-read-buffer-boundaries.test.ts',
      ],
      report: 'mutation-linux.json',
    },
    {
      name: 'windows',
      environment: 'windows',
      requiredReportedSource: 'src/config/safe-repository-access.ts',
      tests: ['tests/safe-repository-completeness.test.ts'],
      report: 'mutation-windows.json',
    },
  ];

  if (options.includeRetired)
    partitions.push(
      {
        name: 'bun-final-assurance-retired',
        environment: 'retired',
        sources: ['src/orchestration/final-assurance.ts'],
        tests: ['tests/final-assurance.test.ts', 'tests/final-assurance-public.test.ts'],
        archivedSelection: {
          reportContour: 'bun-final-assurance',
          registrySha256: [archivedRegistry['450bae06'], archivedRegistry['6feac496'], archivedRegistry.b7387582],
        },
      },
      {
        name: 'bun-cli-init-retired',
        environment: 'retired',
        sources: ['bin/init-core.ts', 'bin/init.ts'],
        tests: ['tests/initialization.test.ts', 'tests/init-entrypoint-v8.test.ts'],
        archivedSelection: { reportContour: 'bun-cli-init', registrySha256: Object.values(archivedRegistry) },
      },
      {
        name: 'bun-cli-init-seven-tests-retired',
        environment: 'retired',
        sources: [...initSources],
        tests: originalInitTests,
        archivedSelection: {
          reportContour: 'bun-cli-init',
          registrySha256: ['826470b6f29b32424d5ef3be1c88480549cef7b6baad05eff0b646355c7ba1d8'],
        },
      },
      {
        name: 'bun-cli-run-retired',
        environment: 'retired',
        sources: ['bin/run.ts'],
        tests: ['tests/run-entrypoint.test.ts', 'tests/bun-cache-routing.test.ts'],
        archivedSelection: { reportContour: 'bun-cli-run', registrySha256: Object.values(archivedRegistry) },
      },
      {
        name: 'bun-cli-routing-contracts-retired',
        environment: 'retired',
        sources: [
          'bin/cli-command-contracts.ts',
          'bin/cli-metadata.ts',
          'bin/cli-error-properties.ts',
          'bin/project-mapping-contract.ts',
          'bin/project-upgrade-repair.ts',
          'bin/reconcile-cli-contracts.ts',
          'bin/run-cli-options.ts',
          'bin/workspace-database-cli.ts',
        ],
        tests: [
          'tests/project-mapping-contract.test.ts',
          'tests/cli-error-properties.test.ts',
          'tests/scope-help-parity.test.ts',
          'tests/project-upgrade-cli-options.test.ts',
          'tests/run-cli-main.test.ts',
          'tests/run-entrypoint.test.ts',
          'tests/project-context-boundary.test.ts',
          'tests/initialization.test.ts',
        ],
        archivedSelection: { reportContour: 'bun-cli-routing-contracts', registrySha256: [archivedRegistry.e8134861] },
      },
      {
        name: 'bun-project-upgrade-storage-admission',
        environment: 'retired',
        sources: ['src/config/project-upgrade-existing-storage-admission.ts'],
        tests: ['tests/bun/project-upgrade-existing-storage-admission.test.ts'],
        report: 'mutation-bun-project-upgrade-storage-admission.json',
      },
      {
        name: 'bun-cli-release-and-installation',
        environment: 'retired',
        sources: [installerContour.source, ...releaseSources],
        tests: [...releaseTests],
        report: 'mutation-bun-cli-release-and-installation.json',
      },
      {
        name: 'bun-session-handoff',
        environment: 'retired',
        sources: [
          'src/orchestration/persistent-session-handoff.ts',
          'src/orchestration/session-handoff.ts',
          'src/orchestration/workflow-plan.ts',
        ],
        tests: ['tests/session-handoff.test.ts', 'tests/bun/persistent-session-handoff.test.ts'],
        report: 'mutation-bun-session-handoff.json',
      },
      {
        name: 'main-contracts',
        environment: 'retired',
        sources: ['src/contracts/public-ingress.ts', 'src/contracts/envelopes.ts'],
        tests: [
          'tests/public-ingress-boundary.test.ts',
          'tests/envelopes-boundary.test.ts',
          // Historical selector only; never execute or rewrite its recorded inputs.
          'tests/fuzz.test.ts',
          'tests/zombies.test.ts',
        ],
        report: 'main-contracts.json',
      },
      {
        name: 'main-governance',
        environment: 'retired',
        sources: ['src/governance/edictum-boundary.ts'],
        tests: [
          'tests/workflow-approval-consumption-contract.test.ts',
          'tests/governance-completeness.test.ts',
          'tests/edictum-workflow-completeness.test.ts',
          'tests/smoke.test.ts',
        ],
        report: 'main-governance.json',
      },
    );

  return partitions;
}
