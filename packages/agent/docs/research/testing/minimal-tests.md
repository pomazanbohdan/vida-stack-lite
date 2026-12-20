---
type: Research
title: Мінімальні перевірки поведінки
---

# Мінімальні перевірки поведінки

Як зменшити вартість перевірок без втрати виявлення дефектів?
Висновок з огляду `patterns-scan-2026-12-20-testing-without-tests.md`
([табличні тести](https://martinfowler.com/articles/tests-as-data.html),
[детермінована симуляція](https://martinfowler.com/articles/deterministic-simulation-testing.html)) —
типи усувають частину внутрішніх станів, схема перевіряє зовнішні дані,
а чисті рішення дозволяють перевіряти закони без запуску CLI.
Таблиця скорочує повторення коду, але може виконувати стільки ж сценаріїв.
Генератор без незалежного критерію правильності не доводить поведінку.

Для Agent вже є [fast-check і маршрути перевірки](../../../package.json).
Ефект на час і кількість дефектів треба виміряти на однакових входах.
Гіпотеза скорочення на 70–80% не є критерієм приймання.
[Рішення](../../decisions/work-items/runtime-first-development.md#підзадача-розробки)

## Інструменти для гейтів

[Zod](https://zod.dev/basics) перевіряє значення на вході. Для внутрішніх
типів достатність компіляції залежить від відсутності змін виконуваного коду.
[Oxlint](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-restricted-imports.html)
обмежує прямі імпорти. Для транзитивних залежностей існує
[dependency-cruiser](https://github.com/sverweij/dependency-cruiser/issues/973).
У цьому проєкті граф уже доступний зі знімка індексу.

[fast-check](https://fast-check.dev/docs/guides/model-based-testing/) відтворює
послідовності команд проти незалежної моделі. [Bun](https://bun.sh/docs/test)
дає JUnit для перевірки виконання. [Stryker](https://stryker-mutator.io/docs/stryker-js/incremental/)
підтримує вибіркові мутації. Інкрементальний кеш сам по собі не доводить
еквівалентності після видалення сценарію. [Гейти Agent](../../../TESTING.md#test-minimization)
відокремлюють цю перевірку від оцінки розміру.
