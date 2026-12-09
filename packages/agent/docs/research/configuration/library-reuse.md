---
type: Research
title: Повторне використання бібліотек у VIDA Agent
---

# Повторне використання бібліотек у VIDA Agent

## Які версії порівнювалися

Станом на 24 листопада 2026 року перевірено фізичне робоче дерево `C:/project/vida-agent`, його маніфест, Bun lockfile, версії встановлених прямих пакетів та npm dist-tag `latest`. Для порівняння взято маніфест коміту релізу v0.1.22. Робоче дерево має незакомічені зміни, зокрема оновлення залежностей. Перед реалізацією власник задачі має вибрати точний Source та повторно звірити pin. [Робочий маніфест](../../../package.json) · [Lockfile](../../../bun.lock) · [Маніфест v0.1.22](https://github.com/pomazanbohdan/vida-stack-lite/blob/7aef693ff341e50bdb8869bcaf67ff7d75125d88/packages/agent/package.json)

| Пряма runtime-залежність Agent | v0.1.22 | Робоче дерево | npm latest |
| --- | --- | --- | --- |
| [@mastra/core](https://registry.npmjs.org/@mastra%2fcore/latest) | 1.76.0 | 1.85.0 | 1.85.0 |
| [@mastra/libsql](https://registry.npmjs.org/@mastra%2flibsql/latest) | 1.26.0 | 1.31.1 | 1.31.1 |
| [@babel/parser](https://registry.npmjs.org/@babel%2fparser/latest) | 8.0.7 | 8.1.2 | 8.1.3 |
| [@cedar-policy/cedar-wasm](https://registry.npmjs.org/@cedar-policy%2fcedar-wasm/latest) | 4.13.0 | 4.15.0 | 4.15.0 |
| [@openclaw/fs-safe](https://registry.npmjs.org/@openclaw%2ffs-safe/latest) | 0.26.2 | 0.28.1 | 0.28.2 |
| [ajv](https://registry.npmjs.org/ajv/latest) | 8.20.0 | 8.20.0 | 8.20.0 |
| [canonicalize](https://registry.npmjs.org/canonicalize/latest) | 5.1.0 | 5.1.0 | 5.1.0 |
| [neverthrow](https://registry.npmjs.org/neverthrow/latest) | 8.2.0 | 8.2.0 | 8.2.0 |
| [yaml](https://registry.npmjs.org/yaml/latest) | 2.9.1 | 2.9.1 | 2.9.1 |
| [zod](https://registry.npmjs.org/zod/latest) | 4.6.6 | 4.6.7 | 4.6.7 |

Із 16 прямих dev-залежностей шість мають новіший npm `latest`. Пари «робоче дерево → реєстр»: `@babel/core` і `@babel/types` 8.1.2 → 8.1.3, `fast-check` 4.10.3 → 4.11.0, `knip` 6.46.1 → 6.48.0, `oxlint` 1.94.0 → 1.95.0, `oxlint-tsgolint` 7.0.2007 → 7.0.2008. Решта збігаються: `@stryker-mutator/api` і `@stryker-mutator/core` 10.1.1, `@types/bun` 1.4.5, `@types/node` 26.6.6, `fast-xml-parser` 5.12.1, `istanbul-lib-coverage` 3.2.2, `istanbul-lib-instrument` 6.0.3, `jszip` 3.10.2, `tar` 7.5.23, `typescript` 7.0.2. Той самий запит для кожної назви відтворюється через `npm view <пакет> dist-tags.latest --registry=https://registry.npmjs.org`.

У кореневому маніфесті та Codex немає прямих runtime/dev-залежностей. У Powers є два dev-піни: `@types/bun` 1.4.2 і `@types/node` 26.6.5. Реалізаційний scope задачі — Agent. [Root](../../../../../package.json) · [Codex](../../../../codex/package.json) · [Powers](../../../../powers/package.json)

## Що вже робить Mastra

Mastra збирає граф та зберігає стан виконання для suspend/resume. Для адаптера LibSQL 1.31.1 реєстр декларує peer `@mastra/core >=1.84.0-0 <2.0.0-0`. Пара 1.85.0 / 1.31.1 у робочому дереві відповідає цьому діапазону. Версію й зміст старої спроби фіксує її власний журнал. [Реліз Core 1.85.0](https://github.com/mastra-ai/mastra/releases/tag/%40mastra%2Fcore%401.85.0) · [Метадані LibSQL 1.31.1](https://registry.npmjs.org/@mastra%2flibsql/1.31.1) · [Mastra snapshots](https://mastra.ai/docs/workflows/snapshots)

| Кандидат на видалення | Результат перевірки |
| --- | --- |
| Порожня стадія в `mastra-boundary.ts` → `flow.map(callback, { id })` | Експеримент у пам’яті на Core 1.85.0 порівняв два графи. `.then(createStep(...))` дає вузол `step` зі схемами входу й виходу. `.map` дає `mapping` без цих схем. Серіалізований граф і перевірка проміжного входу відрізняються навіть за однакового ID. Залишити звичайний крок. [Побудова workflow](../../../src/orchestration/mastra-boundary.ts) · [Mastra control flow](https://mastra.ai/docs/workflows/control-flow) |
| SQL-читання в [session-engine-snapshot.ts](../../../src/orchestration/session-engine-snapshot.ts) → `loadWorkflowSnapshot` | Метод бібліотеки вибирає запис за workflow/run. VIDA шукає всі збіги run ID, щоб відхилити чужий workflow або неоднозначність. Інспекція також перевіряє цілісність і ліміти. Зберегти ці перевірки. |
| Read-only inspection → `createRun` / `LibSQLStore.init()` | Створення run може записати pending snapshot. Ініціалізація storage виконує DDL. Обидві дії змінюють контракт читання. [Межа session bridge](../../../src/orchestration/mastra-session-bridge.ts) · [Mastra storage](https://mastra.ai/docs/storage) |
| [Bun SQLite client](../../../src/orchestration/bun-sqlite-client.ts) → стандартний libSQL client | Адаптер Mastra приймає вже відкритий client. Заміна його власником іншого пулу зачіпає допуск до фізичного файла, чергу, rollback і метадані SQL `RETURNING`. [Регресійні перевірки](../../../tests/bun-sqlite-client.test.ts) |
| Умови YAML → `createPredicateEvaluator` | Це вже передбачено планом Execution Catalog. Попередній probe підтвердив, що `notExists` приймає відсутнє поле. Обов’язкові факти, рівно одна ціль переходу й перевірка прав залишаються у VIDA. [План](../../plans/execution-catalog-and-teams.md#yaml-workflow-transition-refactor) |

Host зберігає журнал, compare-and-swap та відповідальність за видану дію з невідомим результатом. Заміна цих перевірок механізмом відновлення Mastra потребувала б зміни поведінки. [Системний контракт](../../system-specification.md) · [Дослідження меж Mastra](../agent-framework-reference-registry.md#mastra-and-edictum)

## Інші перевірені заміни

- **Zod.** Схема спостереження вимагає UUID для `issue_id`; результат handoff допускає непорожній рядок до 256 символів і перевіряє вкладений результат та digest. Зведення двох валідаторів відкинуло б чинні дані. [Контракт Mastra](../../../src/orchestration/mastra-session-bridge-contract.ts) · [Тести handoff](../../../tests/session-handoff.test.ts)
- **YAML.** Заміна одного скаляра через `Document.setIn` та серіалізацію всього документа не гарантує збереження байтів поза редагованим скаляром. Цю властивість перевіряє конфігураційна операція. [Ініціалізатор](../../../bin/init-configuration.ts) · [Перевірка](../../../tests/consumer-configuration-operation.test.ts)
- **fs-safe.** `hasNodeErrorCode(error, 'ENOENT')` може замінити трирядковий `isMissingAdmissionFile` з одним викликом. В інших схожих місцях VIDA також відхиляє масиви або розпізнає `ENOTDIR`. Масову заміну не плануємо. [Кандидат](../../../bin/forward-candidate-admission.ts)
- **canonicalize.** Серіалізатор 5.1.0 викликає `toJSON`. У VIDA перевірки допустимих даних, кількості вузлів та глибини виконуються перед канонізацією. Їх видалення змінило б набір допустимих входів. [Власник канонізації](../../../src/contracts/canonical-json-core.ts)

## Де можна скоротити код

У `collectAst` власний рекурсивний обхід займає 16 рядків. Публічний `traverse` з `@babel/types` 8.1.2 уже відвідує вузли в потрібному порядку й передає ланцюжок предків. VIDA достатньо зібрати вузли й записати найближчого предка в мапу батьків. [Чинна реалізація](../../../tooling/test-function-audit.ts) · [Вихідний код Babel 8.1.2](https://github.com/babel/babel/blob/v8.1.2/packages/babel-types/src/traverse/traverse.ts)

Агент порівняв копію чинного алгоритму з установленим Babel на Bun 1.4.5. Збіглися порядок, ідентичність вузлів і зв’язки з батьками для 36 вузлів TypeScript, 27 TSX і 14 JavaScript. Корінь не мав батька. На штучному невідомому типі виявлена відмінність: копія відвідала вузол, Babel його пропустив. Приватний `collectAst` отримує дерево від закріпленого парсера через `scanTestFile`. Тому вирішальна перевірка — порівняти звіти справжнього `auditSources` до й після зміни. [Задача й критерії приймання](../../next-actions.md#reuse-babel-traversal-in-the-test-function-audit) · [Профільні тести](../../../tests/test-function-audit.test.ts)

В інших обходів окремі контракти. `function-inventory` приймає також зовнішній AST та відстежує шлях до поля й індексу. `focused-test-guard` переносить область видимості й прив’язки між вузлами. `forward-candidate-admission` перевіряє всі властивості результату підставленого парсера. Доказ для приватного `collectAst` стосується лише цього виклику. [Інвентаризація функцій](../../../tooling/function-inventory.ts) · [Перевірка тестів](../../../tooling/focused-test-guard.ts) · [Допуск кандидата](../../../bin/forward-candidate-admission.ts)
