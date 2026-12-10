---
type: Research
title: T3 Code Workflows як host adapter для VIDA runtime
---

# T3 Code Workflows як host adapter

Статус: **дослідження провалідоване (ember, deepseek; вердикти `V-*.md` … `V6-*.md`).**
Рішення власника від 2026-12-10: [T3 Workflows як host adapter](../../decisions/host-integration/t3-workflows-adapter.md)
(варіант A, `dispatch_cardinality`, умови для `ask()`, drain версій, окремий connector). Відкрите:
ідентифікатори T3.
Архітектурний власник: [system specification](../../system-specification.md) (`## Authority and responsibilities`,
`## Dynamic engine requirements`, `## Host integration direction`). Суміжне дослідження:
[OpenAI execution backends](../openai-execution-backends.md). Рішення:
[T3 Workflows як host adapter](../../decisions/host-integration/t3-workflows-adapter.md).
Робочий запис, звіти ліній R1–R3 і вердикти валідаторів лежать у `.agent/work/t3-workflows-host-adapter/`
(derived evidence, не authority). Зовнішнє дослідження користувача з прикладом ролей
«BA → Architect → Dev → QA» згадане у `WORK.md`, але його текст там не збережено.

Перевірено на `t3 v0.1.15` (бандл встановленого desktop server) і source `18542769`. Також використано
[Workflow Engine docs](https://t3.codes/docs/workflows) та
[t3-workflows SKILL](https://raw.githubusercontent.com/pingdotgg/t3code/main/skills/t3-workflows/SKILL.md).
T3 Workflows — Labs-фіча. Визначення — `.ts` у `~/.t3/workflows/` (або `T3CODE_WORKFLOWS`). Журнал T3 —
derived execution state, не authority VIDA.

## Питання

Як тісно зв'язати VIDA runtime з T3 Code: на що покладатися в T3 Workflows, а що лишається за VIDA.
Окремо досліджено, чи T3 замінює Mastra, чи придатна відповідь `ask()` як approval і як поводитися з
повторами агента та кроків.

## Висновок

1. **T3 не замінює VIDA-контур, а закриває його головну прогалину.**
   - **Що вже є у VIDA:** конфігурований граф стадій, ролі, профілі моделей і parallel-хвилі
     (`agent-runtime.config.v1.yaml`: `workflows`, `teams`, `agents.profiles`). HostState тримає CAS,
     leases і UNKNOWN.
   - **Чого бракує:** «The CLI cannot call session tools or maintain background agents after the session
     exits» ([lifecycle](../../../instructions/development-lifecycle.md) :43-44). T3 workflow може бути
     durable-драйвером цього протоколу.
   - **Чого не робити:** ролі, захардкоджені в T3 TypeScript, створили б другу authority. Це суперечить
     spec :128-147 («Mastra is the only workflow engine… no second scheduler»).
2. **З 13 обов'язків Mastra T3 покриває 3 повністю (≈23%), 4 частково (≈31%), 6 не покриває (≈46%)** (R1).
   - **Повністю:** durable-ланцюг кроків, parallel/join, ідентичність run через `--key`.
   - **Частково:**
     - suspend з типізованим payload;
     - resume зі спостереженнями;
     - durable snapshot;
     - відновлення після збою.
   - **Не покриває:**
     - валідатори snapshot у VIDA (≈1,7 тис. рядків);
     - policy-граф з time travel;
     - Mastra Agent/ToolHooks (фактично не використовуються);
     - адаптер Bun-SQLite/LibSQL;
     - сховище в проєкті та його upgrade;
     - використання як in-process бібліотеки на будь-якій машині й у CI.
   - **Обмеження T3:** це сервер, runs просуваються лише поки він онлайн. Визначення не проходять
     type-check, а `step` виконується at-least-once.
   - **Чого T3 дає більше:** нативно — дочірні runs, цикли кодом і вибір моделі на кожен виклик.
3. **Рекомендований варіант A:** Mastra і HostState лишаються authority, а T3 стає host adapter-ом, який
   виконує вже видані дії.
   - **Розділи spec, яких A не торкається:** :128-165. У :176-207 R3 пропонує одне доповнення до рядка
     Failure recovery (:197): source-writing дія без доказу одиничної видачі ⇒ UNKNOWN. R1 вважав
     :176-207 незмінними. Власник ухвалив `dispatch_cardinality`, і це правило внесено в рядок Failure
     recovery.
   - **Що A додає в `## Host integration direction`:**
     - T3 як адаптер;
     - `dispatch_cardinality`;
     - ідентифікатори T3 і правила доказу видачі (не ухвалені);
     - правила approval.
   - **Варіант B** (T3 як зовнішній виконавець там, де він є): подвійні шляхи storage і тестів.
   - **Варіант C** (повна заміна): прибирає SDK, CLI і CI.
4. **Writer-дії поки не можна запускати через T3 `agent()` чи `agent.try`** (R3).
   - **Автоповтор.** T3 сам повторює хід один раз, коли номер спроби `t` парний, хід завершився з
     provider status `failed` (обрив), а виклик interrupt повернувся без помилки. За замовчуванням
     (`workspace: {type: 'root'}`) повтор іде на новому thread із тим самим brief і в тому самому
     checkout. `agent()` може запросити іншу стратегію `workspace` (наприклад, worktree), але прийнятні
     форми не перевірені. З опцією `thread` той
     самий brief іде в той самий thread. Перед повтором немає бар'єра quiescence. Опції, щоб вимкнути
     повтор, немає.
     `timeout`, ручна зупинка і невдалий старт автоповтору не викликають.
   - **Корекції.** Якщо `returns` порожній або невалідний, T3 двічі просить виправити результат у тому
     самому thread. Агент може переробити роботу під тим самим `issue_id`, і `attempts` цього не покаже.
   - **`resume`.** Після утриманої паузи `agent()` `resume` стартує нову спробу `t+1`, тобто до двох
     видач на кожен `resume`. Пауза `lost` лише знову спостерігає той самий хід. `agent.try` повертає
     збій як дані замість паузи.
   - **Прихований повтор після рестарту.** Після рестарту сервера T3 може дописати в thread «Continue
     where you left off…» (за налаштування `continueThreadsAfterServerUpdate`; значення за
     замовчуванням не перевірене).
   - **Скасування.** `cancel` — це interrupt, а не доказ quiescence.
   - **Що видно в `t3 workflow show --json`:** `attempts`, `status`, `detail`, останні `threadId` і
     `turnId`. Історії thread-ів по спробах немає.

   VIDA не може описати дві видачі під одним `issue_id`. Read-only дії через `agent.try` придатні за
   схемою R3, але лише після spike виклику CLI зі `step`.
5. **Відповідь `ask()` за замовчуванням — не attributable approval** (R2).
   - **Хто може відповісти:**
     - CLI (`t3 workflow signal`) сам видає собі full-access сесію без pairing;
     - агент із shell може так відповісти на питання власного run;
     - channel-сигнали не несуть мітки;
     - буферизований сигнал може відповісти ще до того, як питання відкрилося.
   - **Що в мітці.** `answeredBy` — назва пристрою чи клієнта. На шляху MCP/CLI немає
     `answeredBySession`.
   - **Журнал.** Він лежить у мутабельному sqlite без підпису.
   - **Runtime acceptance — ніколи** через `ask()`.
   - **Source-write і delivery.** Відповідь є лише допоміжним Decision-входом для контролера, який
     встановлює авторизацію з поточної розмови (spec :117-126). Самодостатнім доказом вона не є і
     вимагає всіх умов разом:
     1. **Мітка.** WS/UI-мітка з обома полями, `answeredBy` і `answeredBySession`.
     2. **Сесія.** Вона резолвиться в `auth_sessions` як desktop/mobile/tablet (не `bot`), з subject/method
        не CLI і не MCP, а label збігається.
     3. **Знімок.** Рядок сесії, значення і run/wait/token копіюються у сховище VIDA в момент гейта.
     4. **Digest.** SHA-256 digest точного плану чи артефакту разом із work/scope передається в `data`/`title`
        питання. Вибір має `requireReason`, людина повторює digest у `reason`, а контролер перераховує
        digest і звіряє.
     5. **Одноразовість.** Відповідь свіжа, а контролер фіксує одноразове використання трійки
        `(runId, wait, token)`.
     6. **Без самопогодження.** Сесії, породжені самим run чи його агентами, відхиляються.

## Відповідність T3 ↔ VIDA

| T3 | Роль в адаптері | Обмеження |
| --- | --- | --- |
| `workflow` + `--key` | один run на одну VIDA work/attempt | ухвалено: попередня версія лише дренує незавершені runs і видаляється, коли їх не лишилося |
| `step` | виклики `vida-agent run` (prepare, `--issue-wave`, `--report`, inspect) | at-least-once; кожен виклик має бути безпечним при повторі; `resumeAfter` автоматично відновлює невдалі кроки |
| `agent.try` | виконання однієї виданої read-only дії | автоповтор обірваного ходу; корекції; результат через `t3_submit_output` |
| `model {instanceId, model, options}` | відображення VIDA `agents.profiles.*` на провайдер T3 | requested ≠ observed model; спостерігати окремо (INFERRED) |
| `interactionMode`/`runtimeMode` | — | не забезпечують VIDA `tools_policy`/`egress_policy`; read-only перевіряє VIDA за scoped snapshot |
| `ask()` | нотифікація; approval лише з умовами з висновку 5 | не для Runtime acceptance |
| `invoke`, `within`, `concurrency` | дочірні work, пули агентів | parent не надає child Source-прав |
| `issues.opened`, `webhook`, `every` | тригери VIDA intake | tracker — derived projection, не BR/SR/AC |

## Ідемпотентність протоколу VIDA під повторами T3

Перевірено в `bin/run.ts` (R3):

- **Повторний `--issue-wave` не ідемпотентний.** Застаріла версія дає помилку «ledger version is stale», а
  свіжа — «wave was already issued». Відновлення — звичайний повторний виклик без прапорців: він повертає
  `issued_actions` з `prior_issue_outcome: 'unknown'`.
  Адаптер приймає хвилю лише тоді, коли всі `action_statuses` мають значення `issued_outcome_uncertain`
  і в журналі T3 ще немає кроку `act-*`. Інакше хвиля стоїть як UNKNOWN. Відсутність `act-*` доводить, що
  видачі не було, лише за припущення, що T3 записує рядок кроку до запуску thread (порядок `stepStarted →
  start`, INFERRED).
- **Ідентичний `--report` ідемпотентний.** Він повертає `report_retrieved` навіть із застарілою версією.
  Звіт з іншим тілом дає помилку. Звіти однієї хвилі треба серіалізувати.
- **`changed_paths` звіряється.** Для writer-а це diff scoped snapshot проти beforeimage. Ефекти поза
  оголошеними шляхами snapshot не бачить (INFERRED як ризик).

## Цільова схема адаптера (read-only MVP, пропозиція R3)

Кроки: `vida-prepare` → `issue-w<k>` → `agent.try("act-<action>")` → `attempts-<action>` (знімок
`show --json`) → `report-<action>` → наступна хвиля, доки Mastra не дійде terminal stage.

Спостереження будується детерміновано з журнальних значень: `tool_call_ref = t3:thread:<threadId>`, а
`evidence_refs` містить `t3:run:<runId>` і кількість спроб.

Обробка результату:
- **Read-only, `done` при `attempts > 1`:** продовжує, а кількість спроб фіксується в evidence.
- **Read-only, збій `agent.try` (`failed`):** звіт `reported_failed`, який VIDA трактує як uncertain.
- **Writer:** `attempts > 1` чи будь-який збій ⇒ UNKNOWN, через звіт `reported_failed`, який VIDA
  трактує як uncertain. Це окремий трек (висновок 4).

Для read-only MVP змін коду VIDA не потрібно. Передумова — spike виклику CLI зі `step`.

## Зміни S/C

Ухвалено 2026-12-10 і внесено в spec:
- **S, Host integration direction:**
  - T3 Workflows як host adapter;
  - поле `dispatch_cardinality` (`at_most_once` | `at_least_once`) для кожного шляху видачі адаптера.
    Шлях `at_least_once` або будь-який без доказу одиничної видачі отримує лише профілі з
    `mutation_scope` ≠ `repository_source`;
  - умови для `ask()` як допоміжного Decision-входу (висновок 5) і заборона `ask()` для Runtime acceptance;
  - одна активна версія workflow-файлу, попередня лише дренує незавершені runs;
  - T3 — окремий connector-адаптер, не native session tools (spec :133); native session handle
    ідентифікує T3 run.
- **S, Dynamic engine requirements (:197, Failure recovery):** source-writing дія без доказу одиничної
  видачі ⇒ UNKNOWN.

Пропозиції, не схвалені:
- ідентифікатори T3: `tool_call_ref`, `evidence_refs`;
- правила доказу одиничної видачі.
- **C:**
  - адаптер, бо connector seam досі GAP (spec :3295-3296);
  - шаблон workflow-файлу, який генерує пакет. Одна активна версія; попередню T3 тримає, доки її runs не
    завершаться;
  - відображення profile → T3 `model`;
  - за потреби — ідемпотентне «retrieve issued wave».
- **Writer-дії, окремий трек.**
  - Варіанти:
    - spike запуску thread зі `step` з детермінованим `clientRequestId` в обхід `agent()` (at-most-once,
      лише якщо T3 дедуплікує за `clientRequestId`/`commandId`; не перевірено);
    - upstream-опція T3 для вимкнення автоповтору.
  - **Що spike не закриває:** lease і native handle, worktree як task source root, корекції, повтор після
    рестарту.
  - **S-рішення (рішення 11):** у режимі T3 writer іде лише шляхом одиничної видачі бриджа; до доказу
    writer-стадії чекають, native-виконання немає.

## Невирішене

Ці питання потребують рішення власника:
- ідентифікатори T3 і правила доказу одиничної видачі.

Ще не перевірено:
- виклик `child_process` зі `step`;
- дедуплікація запуску за `commandId` під час crash-replay;
- семантика послідовності `stepStarted → start` (`n(a,b)` у бандлі);
- форми `workspace: worktree` і чи можна прив'язати worktree як task source root;
- значення `continueThreadsAfterServerUpdate` за замовчуванням;
- scope-gating `workflowsAnswer`;
- зберігання записів `auth_sessions`.
