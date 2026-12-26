---
type: Implementation Plan
title: Ревізія тестів Agent у межах лімітів
---

# Ревізія тестів Agent у межах лімітів

[Черга Agent](../next-actions.md) охоплює всі сценарії, зокрема параметризовані
й зареєстровані через допоміжні функції. Файли понад ліміти веде
`quality:test-size`. Тут зібрано решту файлів без підтвердженої ревізії.
Під час звірки додавати нові й пропущені набори з обох коренів, включно
з тими, які після скорочення перестали перевищувати ліміти.

## Коли знімати файл із черги

1. За [minimal-tests.md](../research/testing/minimal-tests.md) визначити,
   який дефект виявляє кожен сценарій. Перевірити також спільні фікстури,
   побудову даних, запуск процесів і зовнішні ефекти.
2. Спочатку усунути дорогу повторну підготовку. Залишити окремі перевірки
   різних відмов і реальних меж. Якщо набір уже мінімальний, зафіксувати
   обґрунтування без формального переписування.
3. Звірити фактично виконані сценарії та час на однакових входах.
   Для замін і вилучень застосувати [TESTING.md](../../TESTING.md#test-minimization).
   Прибрати рядок після перевірки, зберігши рішення й докази в записі роботи.

## Відкриті набори

Шляхи відносно `packages/agent`. Початковий порядок враховує
[оцінки часу](../../tooling/gate-shards.json). Суміжні сценарії зі спільною
підготовкою варто перевіряти разом. Тривалість сама по собі не виправдовує вилучення тесту.

- [ ] `tests/automatic-work-correction.test.ts`
- [ ] `tests/documentation-policy-transition.test.ts`
- [ ] `tests/bun/host-state-session-producer.test.ts`
- [ ] `tests/git-quality-custody.test.ts`
- [ ] `tests/git-precommit-entrypoint.test.ts`
- [ ] `tests/consumer-relocation-effects.test.ts`
- [ ] `tests/consumer-clean-initialization-reacquisition.test.ts`
- [ ] `tests/consumer-clean-initialization-apply.test.ts`
- [ ] `tests/consumer-configuration-archive-recovery.test.ts`
- [ ] `tests/audit-partial-init.test.ts`
- [ ] `tests/consumer-clean-initialization-publication.test.ts`
- [ ] `../../tests/agent/git-quality-hooks.test.ts`
- [ ] `tests/runtime-config-rebind-source.test.ts`
- [ ] `tests/consumer-clean-initialization-recovery.test.ts`
- [ ] `tests/bun/host-state-correction-repair-apply.test.ts`
- [ ] `tests/bun/host-state-governance-approval.test.ts`
- [ ] `tests/completed-source-workflow-release.test.ts`
- [ ] `tests/readonly-bookkeeping-archive.test.ts`
- [ ] `tests/automatic-work-admission-context.test.ts`
- [ ] `tests/runtime-config-rebind-limits.test.ts`
- [ ] `tests/bun/host-state-source-host-continuation.test.ts`
- [ ] `tests/bun/host-state-correction-repair-normalize.test.ts`
- [ ] `tests/consumer-clean-initialization-drift.test.ts`
- [ ] `tests/consumer-project-relocation.test.ts`
- [ ] `tests/bun/host-state-legacy-source-reconciliation.test.ts`
- [ ] `tests/crap-gate-cli.test.ts`
- [ ] `tests/run-entrypoint-fast-checks.test.ts`
- [ ] `tests/bun/host-state-legacy-frontier-reviewers.test.ts`
- [ ] `tests/local-work-item-hardening.test.ts`
- [ ] `tests/bun/host-state-correction-repair-issued.test.ts`
- [ ] `tests/automatic-work-absorption.test.ts`
- [ ] `tests/bun/host-state-legacy-frontier-continuation.test.ts`
- [ ] `tests/knip-precommit.test.ts`
- [ ] `tests/run-entrypoint-mutation-frontier.test.ts`
- [ ] `tests/staged-git-snapshot.test.ts`
- [ ] `tests/writer-postimage-rollover.test.ts`
- [ ] `tests/bun/host-state-prewriter.test.ts`
- [ ] `tests/bun/host-state-synthesis-correction.test.ts`
- [ ] `tests/automatic-work-source-writer.test.ts`
- [ ] `tests/bun/terminal-assurance-atomic.test.ts`
- [ ] `tests/completed-readonly-capture.test.ts`
- [ ] `tests/safe-repository-large-file-custody.test.ts`
- [ ] `tests/run-entrypoint-ordinary.test.ts`
- [ ] `tests/automatic-work-admission-evidence.test.ts`
- [ ] `tests/coverage-runner-lock-custody.test.ts`
- [ ] `tests/windows-exclusive-create.test.ts`
- [ ] `tests/automatic-work-source-report.test.ts`
- [ ] `tests/bun/host-state-maintenance-work-read.test.ts`
- [ ] `tests/smoke.test.ts`
- [ ] `tests/fuzz-install-toolchain.test.ts`
- [ ] `tests/admitted-runtime-canonical-intake.test.ts`
- [ ] `tests/bounded-subprocess.test.ts`
- [ ] `tests/bun/host-state-configured-continuation.test.ts`
- [ ] `tests/coverage-runner-lock-focused.test.ts`
- [ ] `tests/quality-execution-image.test.ts`
- [ ] `tests/automatic-work-state-repair.test.ts`
- [ ] `tests/bun/paused-replacement-rollover.test.ts`
- [ ] `tests/clean-initialization-fence.test.ts`
- [ ] `tests/consumer-configuration-frozen-relocation.test.ts`
- [ ] `tests/documentation-policy-cli-options.test.ts`
- [ ] `tests/host-prepared-start.test.ts`
- [ ] `tests/property.test.ts`
- [ ] `tests/run-entrypoint-mutation-intake.test.ts`
- [ ] `tests/bun/host-state-consumer-migration-restore.test.ts`
- [ ] `tests/bun/host-state-consumer-migration-wrapper.test.ts`
- [ ] `tests/bun/host-state-database-inode-projection.test.ts`
- [ ] `tests/bun/host-state-maintenance-mutation.test.ts`
- [ ] `tests/bun/ledger-schema-presence.test.ts`
- [ ] `tests/bun/paused-resume-archive.test.ts`
- [ ] `tests/coverage-runner-lock-selection.test.ts`
- [ ] `tests/deep-property-runner.test.ts`
- [ ] `tests/dependency-qualification.test.ts`
- [ ] `tests/project-configuration-contract.test.ts`
- [ ] `tests/retarget-handoff-verifier.test.ts`
- [ ] `tests/windows-owned-process.test.ts`
- [ ] `tests/automatic-work-consumer-recovery.test.ts`
- [ ] `tests/bun/source-preflight-operations.model.test.ts`
- [ ] `tests/product-config-adoption-v2.test.ts`
- [ ] `tests/release-source-assurance.test.ts`
- [ ] `tests/run-entrypoint-mutation-refusals.test.ts`
- [ ] `tests/run-entrypoint-prepared-work.test.ts`
- [ ] `tests/sdk-package-compatibility.test.ts`
- [ ] `../../tests/agent/cloud-bootstrap.test.ts`
- [ ] `tests/bun-pack-metadata.test.ts`
- [ ] `tests/bun/host-state-code-only-recovery.test.ts`
- [ ] `tests/bun/host-state-expired-recovery.test.ts`
- [ ] `tests/bun/host-state-governance-persistence.test.ts`
- [ ] `tests/bun/host-state-lazy-ownership.test.ts`
- [ ] `tests/bun/host-state-maintenance-fence-inspection.test.ts`
- [ ] `tests/bun/host-state-maintenance-planning.test.ts`
- [ ] `tests/bun/host-state-owner-recovery-preview.test.ts`
- [ ] `tests/bun/host-state-readonly-release.test.ts`
- [ ] `tests/bun/host-state-reconciliation-gate.test.ts`
- [ ] `tests/bun/host-state-workstate-schema-admission.test.ts`
- [ ] `tests/bun/host-state-writer-heartbeat.test.ts`
- [ ] `tests/clean-publication-locks.test.ts`
- [ ] `tests/configured-context.test.ts`
- [ ] `tests/coverage-gate-cli.test.ts`
- [ ] `tests/implementation-scope.test.ts`
- [ ] `tests/lint-tsuka.test.ts`
- [ ] `tests/project-configuration-rebind-binding.test.ts`
- [ ] `tests/project-source-domain-contract.test.ts`
- [ ] `tests/run-entrypoint-cli-main.test.ts`
- [ ] `tests/safe-repository-directory-custody.test.ts`
- [ ] `tests/audit-package-context.test.ts`
- [ ] `tests/audit-state-replay-regressions.test.ts`
- [ ] `tests/automatic-work-admission-fixture.test.ts`
- [ ] `tests/baseline-function-mapping.test.ts`
- [ ] `tests/bun-1.5-cli-exit-hardening.test.ts`
- [ ] `tests/bun-sqlite-client.test.ts`
- [ ] `tests/bun/host-state-recovery-reservation.test.ts`
- [ ] `tests/campaign-coverage-replay.test.ts`
- [ ] `tests/clean-cli.test.ts`
- [ ] `tests/completed-source-report-recovery-cli.test.ts`
- [ ] `tests/config-rebind-schema-contract.test.ts`
- [ ] `tests/configure-cli.test.ts`
- [ ] `tests/consumer-configuration-journal.test.ts`
- [ ] `tests/coverage-counters.test.ts`
- [ ] `tests/coverage-math.test.ts`
- [ ] `tests/coverage-provenance.test.ts`
- [ ] `tests/coverage-runner-lock-bootstrap.test.ts`
- [ ] `tests/coverage-test-imports.test.ts`
- [ ] `tests/crap-applicability.test.ts`
- [ ] `tests/documentation-clear-custody.test.ts`
- [ ] `tests/fingerprint.test.ts`
- [ ] `tests/fuzz-authorization.test.ts`
- [ ] `tests/fuzz-config.test.ts`
- [ ] `tests/git-quality-scratch-budget.test.ts`
- [ ] `tests/historical-research-lineage.test.ts`
- [ ] `tests/host-ledger-archive.test.ts`
- [ ] `tests/host-ledger-rollover-rehearsal.test.ts`
- [ ] `tests/host-unprepared-journal.test.ts`
- [ ] `tests/maintained-source-inventory.test.ts`
- [ ] `tests/mutation-command-contract.test.ts`
- [ ] `tests/no-comments-plugin.test.ts`
- [ ] `tests/observed-testing.test.ts`
- [ ] `tests/portable-instructions.test.ts`
- [ ] `tests/private-method-coverage.test.ts`
- [ ] `tests/product-runtime-config.test.ts`
- [ ] `tests/project-initialization-binding.test.ts`
- [ ] `tests/project-initialization-record.test.ts`
- [ ] `tests/project-mapping-contract.test.ts`
- [ ] `tests/project-paths-contract.test.ts`
- [ ] `tests/recover-issued-source-report-cli.test.ts`
- [ ] `tests/runtime-package-layout.test.ts`
- [ ] `tests/safe-repository-async-fd-primitives.test.ts`
- [ ] `tests/safe-repository-file-identity.test.ts`
- [ ] `tests/workflow-plan-contract.test.ts`
- [ ] `tests/zombies.test.ts`
- [ ] `tests/acceptance-manifest-schema.test.ts`
- [ ] `tests/ancestor-read-efficiency.test.ts`
- [ ] `tests/bun-1.5-junit-parity.test.ts`
- [ ] `tests/bun/lifecycle-intake.model.test.ts`
- [ ] `tests/bun/service-operation-launch-predicates.test.ts`
- [ ] `tests/bun/task-source-binding.test.ts`
- [ ] `tests/campaign-evidence.test.ts`
- [ ] `tests/candidate-preflight.test.ts`
- [ ] `tests/captured-json-module.test.ts`
- [ ] `tests/captured-module-contents.test.ts`
- [ ] `tests/check-primitives.unit.test.ts`
- [ ] `tests/ci-runtime-diagnostic.test.ts`
- [ ] `tests/cli-error-properties.test.ts`
- [ ] `tests/completed-source-journal.test.ts`
- [ ] `tests/consumer-clean-journal-v2.test.ts`
- [ ] `tests/contour-measurements.test.ts`
- [ ] `tests/coverage-cli-foreign-spawn.test.ts`
- [ ] `tests/coverage-image-context.test.ts`
- [ ] `tests/coverage-shard-evidence.test.ts`
- [ ] `tests/coverage-shard-plan.test.ts`
- [ ] `tests/crap-gate-disposition.test.ts`
- [ ] `tests/cross-file-interference-canary.test.ts`
- [ ] `tests/deferred-attestation.test.ts`
- [ ] `tests/documentation-policy.test.ts`
- [ ] `tests/environment-path.test.ts`
- [ ] `tests/execution-catalog-compiler-gates.test.ts`
- [ ] `tests/final-crap-evidence.test.ts`
- [ ] `tests/focused-test-guard.test.ts`
- [ ] `tests/forward-controller-values.test.ts`
- [ ] `tests/forward-lifecycle-clear-ingress.test.ts`
- [ ] `tests/forward-review-digest.test.ts`
- [ ] `tests/forward-scope-loader-denial.test.ts`
- [ ] `tests/fs-safe-archive-entry.test.ts`
- [ ] `tests/function-inventory.test.ts`
- [ ] `tests/fuzz-envelopes.test.ts`
- [ ] `tests/fuzz-public-ingress.test.ts`
- [ ] `tests/host-capability-boundary.test.ts`
- [ ] `tests/host-persisted-row-differential.test.ts`
- [ ] `tests/host-persisted-row-payload-differential.test.ts`
- [ ] `tests/host-persisted-row-snapshot-differential.test.ts`
- [ ] `tests/host-state-cas-contract.test.ts`
- [ ] `tests/init-product-model-input.test.ts`
- [ ] `tests/init-product-model-prompt.test.ts`
- [ ] `tests/init-product-model-terminal.test.ts`
- [ ] `tests/initial-source-phase-timing.test.ts`
- [ ] `tests/linux-release-install.test.ts`
- [ ] `tests/local-work-item-fixture-custody.test.ts`
- [ ] `tests/mastra-ledger-codec.property.test.ts`
- [ ] `tests/measured-quality-maxima.test.ts`
- [ ] `tests/mutation-artifact-reader.test.ts`
- [ ] `tests/mutation-evidence-classifier.test.ts`
- [ ] `tests/mutation-evidence-mixed-errors.test.ts`
- [ ] `tests/mutation-input-descriptor.test.ts`
- [ ] `tests/mutation-output-slow-sync.test.ts`
- [ ] `tests/native-mutation-mechanics.test.ts`
- [ ] `tests/native-mutation-output.test.ts`
- [ ] `tests/owned-cleanup-completion.test.ts`
- [ ] `tests/owned-process-group.test.ts`
- [ ] `tests/owned-staging.test.ts`
- [ ] `tests/payload-source-provenance.test.ts`
- [ ] `tests/predicate-primitives-differential.test.ts`
- [ ] `tests/product-config-context-v2.test.ts`
- [ ] `tests/product-model.test.ts`
- [ ] `tests/public-cli-fixture-timing.test.ts`
- [ ] `tests/published-baseline-reference.test.ts`
- [ ] `tests/published-coverage-inputs.test.ts`
- [ ] `tests/quality-final-prerequisite.test.ts`
- [ ] `tests/quality-git-snapshot.test.ts`
- [ ] `tests/quality-image-mounts.test.ts`
- [ ] `tests/rebind-fence-binding.test.ts`
- [ ] `tests/reclaim-guard-native.test.ts`
- [ ] `tests/reclaim-guard-restoration.test.ts`
- [ ] `tests/release-file-identity.test.ts`
- [ ] `tests/release-source-inventory.test.ts`
- [ ] `tests/release-tag-readback.test.ts`
- [ ] `tests/research-decision-record-validation.test.ts`
- [ ] `tests/research-journal-activation-differential.test.ts`
- [ ] `tests/research-journal-binding-differential.test.ts`
- [ ] `tests/research-journal-input-validation.test.ts`
- [ ] `tests/research-journal-instruction-entry-differential.test.ts`
- [ ] `tests/research-journal-record-plan-differential.test.ts`
- [ ] `tests/research-journal-write-plan-differential.test.ts`
- [ ] `tests/research-source-catalog.test.ts`
- [ ] `tests/run-cli-main.test.ts`
- [ ] `tests/runtime-config-rebind-delivery.test.ts`
- [ ] `tests/runtime-endpoint-comparison.test.ts`
- [ ] `tests/runtime-timing-output.test.ts`
- [ ] `tests/safe-repository-decision-core.test.ts`
- [ ] `tests/safe-repository-linux-simulation.test.ts`
- [ ] `tests/schema-registry.test.ts`
- [ ] `tests/sdk-artifact-capture.test.ts`
- [ ] `tests/sdk-test-input-mode.test.ts`
- [ ] `tests/staged-ts-only-precommit.test.ts`
- [ ] `tests/standalone-compile-options.test.ts`
- [ ] `tests/standalone-identity-target.test.ts`
- [ ] `tests/standalone-resource-custody-contract.test.ts`
- [ ] `tests/target-critical-section.test.ts`
- [ ] `tests/task-architecture.test.ts`
- [ ] `tests/ts-only-source-gate.test.ts`
- [ ] `tests/windows-push-profile.test.ts`
- [ ] `tests/windows-readonly-metadata.test.ts`
- [ ] `tests/work-item-catalog.test.ts`
- [ ] `tests/workflow-approval-consumption-contract.test.ts`
- [ ] `../../tests/agent/check-documentation.test.ts`
- [ ] `../../tests/agent/cloud-tooling-contracts.test.ts`
- [ ] `../../tests/agent/cloud-tooling-setup.test.ts`
- [ ] `../../tests/agent/forward-documentation-clear.test.ts`
- [ ] `../../tests/agent/forward-invocation-lock.test.ts`
- [ ] `../../tests/agent/forward-review-shared.test.ts`
- [ ] `../../tests/agent/sdk-coverage-readiness.test.ts`
