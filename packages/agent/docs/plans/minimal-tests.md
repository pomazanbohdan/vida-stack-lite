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

- [ ] `tests/no-comments-plugin.test.ts`
- [ ] `tests/observed-testing.test.ts`
- [ ] `tests/portable-instructions.test.ts`
- [ ] `tests/runtime-package-layout.test.ts`
- [ ] `tests/safe-repository-async-fd-primitives.test.ts`
- [ ] `tests/safe-repository-file-identity.test.ts`
- [ ] `tests/zombies.test.ts`
- [ ] `tests/ancestor-read-efficiency.test.ts`
- [ ] `tests/bun/lifecycle-intake.model.test.ts`
- [ ] `tests/bun/service-operation-launch-predicates.test.ts`
- [ ] `tests/bun/task-source-binding.test.ts`
- [ ] `tests/campaign-evidence.test.ts`
- [ ] `tests/contour-measurements.test.ts`
- [ ] `tests/cross-file-interference-canary.test.ts`
- [ ] `tests/deferred-attestation.test.ts`
- [ ] `tests/final-crap-evidence.test.ts`
- [ ] `tests/fs-safe-archive-entry.test.ts`
- [ ] `tests/initial-source-phase-timing.test.ts`
- [ ] `tests/linux-release-install.test.ts`
- [ ] `tests/local-work-item-fixture-custody.test.ts`
- [ ] `tests/measured-quality-maxima.test.ts`
- [ ] `tests/mutation-output-slow-sync.test.ts`
- [ ] `tests/native-mutation-mechanics.test.ts`
- [ ] `tests/native-mutation-output.test.ts`
- [ ] `tests/owned-cleanup-completion.test.ts`
- [ ] `tests/owned-process-group.test.ts`
- [ ] `tests/owned-staging.test.ts`
- [ ] `tests/payload-source-provenance.test.ts`
- [ ] `tests/public-cli-fixture-timing.test.ts`
- [ ] `tests/reclaim-guard-native.test.ts`
- [ ] `tests/research-source-catalog.test.ts`
- [ ] `tests/safe-repository-decision-core.test.ts`
- [ ] `tests/safe-repository-linux-simulation.test.ts`
- [ ] `tests/target-critical-section.test.ts`
