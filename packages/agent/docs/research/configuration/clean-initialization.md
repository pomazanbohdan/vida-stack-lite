---
type: Research
title: Clean initialization — preservation та effect owner
---

# Clean initialization

Чинний `clean-init` використовує V2. Користувацьку авторизацію визначає [рішення](../../decisions/configuration/clean-init-authorization.md). Поточний стан кваліфікації та приймання належить [черзі Task 6](../../next-actions.md#runtime-task-6--профілі-поставка-і-звичайна-задача).

## Поточний owner

- [Публічний CLI](../../../bin/clean-init.ts) і [власник ефектів](../../../bin/consumer-clean-initialization-operation.ts) виконують V2 plan, inspect, apply, resume та retire. Операції перевіряють зв'язування з репозиторієм, згоду й точні байти журналу.
- Збережений журнал V1 не читається: [кодек V2](../../../bin/consumer-clean-initialization-v2.ts) та ініціалізатор відмовляють явно й не змінюють його байтів. [Спостереження V2](../../../bin/consumer-clean-initialization-capture.ts) захищає `.agent/work` і налаштовані продуктові шляхи. Переміщення проєктів має власний [контур конфігурації](../../../bin/consumer-project-relocation.ts).
- [Ініціалізатор](../../../bin/init-core.ts) готує і завершує конфігурацію під чинним допуском init/config і звіряє точний журнал.
- Перевірки охоплюють [кодек V2](../../../tests/consumer-clean-journal-v2.test.ts), [спостереження V2](../../../tests/consumer-clean-initialization-capture.test.ts) і ефекти V2 ([apply](../../../tests/consumer-clean-initialization-apply.test.ts), [публікація](../../../tests/consumer-clean-initialization-publication.test.ts), [дрейф](../../../tests/consumer-clean-initialization-drift.test.ts), [повторне захоплення](../../../tests/consumer-clean-initialization-reacquisition.test.ts), [відновлення](../../../tests/consumer-clean-initialization-recovery.test.ts)).

## Визначені межі

Докази початкового C1 збережені для `205157d6`. Незалежні перевірки MET і Quality/Security пройшли, Root зафіксував 9 тестів і 58 тверджень. Вихідний V1-план спостерігав усе `.agent/work` як можливий архівний вхід. Перевірка preservation привела до окремого V2-маршруту.

Installed 0.1.9 audit2026-11-03: 9 read-only CLI invocations завершилися exit0; 251/251 owner-selected manifest resources збігаються з installed bytes. New product fields/clean-init effects у public help відсутні; це capability gap, а не missing-resource corruption. Initial diagnostic помилково включив 3 build-only modules, його failure збережено та виправлено окремою owner-bound reconciliation. Raw evidence: `.agent/work/runtime-project-model-implementation-20261102/resume-20261103/clean-init-r1/`.

Independent Go preflight CHANGES виявив preservation blockers: whole `.agent/work` candidate, відсутню custody старого init receipt і відсутню seam збереження project sidecar. Root прийняв окремий v2 та послідовні C1–C3 у [engineering contract](../../decisions/configuration/runtime-project-model.md#engineering-contract-clean-init-v2). Часткова retirement/unfence не прийнята; blanket guessed docs protection не замінює actual configured union. На етапі C1 збережено вихідні байти схеми й кодека V1.

Task3 original attempt1 лишається INTAKE/active з expired lease, journal1/work1/ledger9 та без pending actions. Public unissued-owner inspect і один supported expired-lease recovery повернули terminal generic GAP; наступний public inspect підтвердив exact unchanged state. Перший Source-only legacy guard відмовить logical bundle, якщо до нього дійде виклик; native envelope не називає failing predicate. Preflight припущення, що INTAKE означає відсутність prepared items, не доведене: retained admit output має ready wave/next action. Не поширювати Source-only recovery boundary або вважати ці відмови Source grant, completion чи no-effect proof для інших операцій.

Зберігати `.agent/work`, configured product stores, Source, canonical wiki/requirements, evidence і FAIL/UNKNOWN за чинними шляхами. Захищати union усіх продуктових mappings і відмовлятися від ambiguous overlaps. Archive виконується лише для явно дозволених managed integration objects із verified beforeimages; operation history/lock не архівуються самі. Існування backup не дає права на blind move або overwrite.

## Вимоги до відновлення

Власник відновлення звіряє версію журналу, допуск Host і init/config, стан CAS та завершення архівування. Inspect/resume мусять розрізняти exact before, exact after, both/neither/mismatch і зберігати unknown effects без повторення. Restore не перезаписує змінений destination. Матеріальні product/prefix/path значення залишаються відповідями користувача.

Raw report і hashes: `.agent/work/runtime-project-model-implementation-20261102/task-3-clean-init-owner-research.md`; inspected planner SHA256 `7a98f7c4cda8f0a7d72aeb83e29b7769ef94b60510b988f33ad4e03114859798`. Report не змінював Source і не запускав tests/effects. Матеріали фіксують межі перед першою реалізацією.
