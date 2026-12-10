---
type: Decision Record
title: T3 Code Workflows як host adapter
---
# T3 Code Workflows як host adapter

Статус: погоджено користувачем 2026-12-10 у Root-розмові (T3 thread `8678cec9-159e-4437-9a41-516460d92c64`).
Власник продукту: Agent; publisher: Root. Implemented Source і Runtime acceptance: відсутні.
Доказова база: [дослідження T3 Workflows](../../research/host-integration/t3-workflows.md).

## Рішення

1. **Варіант A.**
   - **Ролі.** T3 Code Workflows стає host adapter-ом, тобто durable-драйвером наявного протоколу prepare,
     `--issue-wave` і `--report` для вже виданих дій.
   - **Authority.** Mastra і HostState лишаються authority: граф стадій, snapshot, CAS, ownership і
     приймання. Журнал T3 — derived execution state.
   - **Що змінюється в spec.** Spec доповнено в `## Host integration direction` та в рядку Failure recovery.
2. **`dispatch_cardinality`.**
   - **Поле.** Адаптер оголошує `at_most_once` або `at_least_once`.
   - **Обмеження.** Адаптер `at_least_once` або будь-який без доказу одиничної видачі отримує лише профілі з
     `mutation_scope` ≠ `repository_source`.
   - **T3 `agent()`/`agent.try` — це `at_least_once`.** Обірваний хід T3 автоматично видає повторно.
   - **Writer-дії.** Вони лишаються в інтерактивній сесії, доки не буде доведено одиничну видачу.
3. **`ask()`.**
   - **Source-write і delivery.** Відповідь є лише допоміжним Decision-входом для контролера, який
     встановлює авторизацію з поточної розмови. Вона вимагає всіх умов разом:
     - **Мітка.** Відповідь прийшла WS-шляхом і має обидва поля, `answeredBy` і `answeredBySession`.
     - **Сесія.** Вона резолвиться в `auth_sessions` як desktop, mobile або tablet. Subject і method не CLI
       і не MCP, а `client_label` збігається з `answeredBy`.
     - **Digest.** Питання несе в `data` або `title` SHA-256 digest точного плану чи артефакту разом із work
       і scope. Вибір має `requireReason`, людина повторює digest у `reason`, а контролер перераховує його і
       звіряє.
     - **Знімок.** Рядок сесії, значення з міткою і run/wait/token копіюються у сховище VIDA в момент гейта.
     - **Свіжість і одноразовість.** `answeredAt` у вікні гейта, а контролер фіксує одноразове використання
       трійки `(runId, wait, token)`.
     - **Без самопогодження.** Сесія не породжена тим самим run чи його агентами.
   - **Runtime acceptance.** Через `ask()` — ніколи.
4. **Версії workflow-файлу.** Активна версія одна. Попередню T3 тримає лише для drain незавершених runs.
   Умова видалення: у попередньої версії не лишилося незавершених runs. Це тимчасовий механізм у межах
   final-state-only.
5. **Тип адаптера (spec :133).** T3 — окремий connector-адаптер, а не native session tools. Його
   спостереження нормалізує адаптер, native session handle ідентифікує T3 run, а довіра оркеструючої
   сесії на нього не поширюється.

## Відкрите

- Ідентифікатори T3 у спостереженнях (`tool_call_ref`, `evidence_refs`) і правила доказу одиничної
  видачі — пропозиції R3, не схвалені.
- Spike для read-only MVP: виклик CLI зі `step`, дедуплікація запуску, форми `workspace`.
- Порядок T3 серед інших адаптерів (OpenAI Agents API → Agents SDK → Codex) не змінено.
