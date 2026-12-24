# Runtime next actions

Owner: repository maintainers. Updated: 2026-12-22.
Class: derived task queue for Agent, Plugin and Powers. The [system specification](system-specification.md),
[development lifecycle](../instructions/development-lifecycle.md) and
[testing policy](../TESTING.md) retain their contract ownership.

## Active task list

[Agent](#agent) · [Powers](#powers) · [Plugin](#plugin)

Пріоритет Agent — відкриті умови Runtime Task 6. Один цикл поставки охоплює
одну задачу та її причинні блокери. Діють [маршрутизація](../instructions/requirement-routing.md),
[цикл](decisions/work-items/runtime-first-development.md), [Task 0](plans/execution-catalog-and-teams.md#task-0--freeze-the-execution-boundary-and-causal-prerequisites)
та [межі виконання](../instructions/development-lifecycle.md).
Powers має власні [правила](../../powers/AGENTS.md) і [критерії](../../powers/docs/acceptance.md).

### Agent

**Кожна підзадача розробки** виконує [контракт закриття](../TESTING.md#development-task).
Один критерій приймання охоплює код і мінімальну достатню перевірку. Докази та незалежна
перевірка залишаються обов’язковими. [Рішення](decisions/work-items/runtime-first-development.md#підзадача-розробки)

#### Черга виконання Agent

**Перший результат** — підтвердити на встановленій версії корекцію після
відомого збою writer. Реалізація A2b у `683a5a6c` вже входить до main.
Відсутність квитанцій prewriter не визначає наслідків роботи writer.
UNKNOWN лишається для інспекції без повтору. **A2b.1 Source:** на ревізії
`95d34a20c` повну перевірку Source пройдено — `stopped-source-capture`,
`lifecycle-state`, `runtime-config-rebind` (224 pass / 0 fail) і повний набір
`test:host-state` (382 pass + 1 skip); докази в
`.agent/work/a2b1-source-verification-20261222/WORK.md`. A2b.2 Runtime лишається
відкритою до дозволеної поставки цієї ревізії.

| Задача | Залежність | Доказ закриття |
| --- | --- | --- |
| A2b.1 · Source | Реалізація B4 | На чистій ревізії пройдено повну перевірку Source, включно з переходами PLAN і EXECUTE, відмовами та збереженням стану |
| A2b.2 · Runtime | A2b.1, дозволена поставка цієї ревізії | На одному встановленому пакеті підтверджено наслідки збою, захоплення стану і корекцію зі свіжим дозволом. Версія, виклик і результат зв’язані |
| A3b.1 · prewriter | Ізольована задача з відомим збоєм читання до запуску writer | Підтверджено право відновлення через `--recover-failed-prewriter-owner` |
| A3b.2 · prewriter | A3b.1, той самий запуск | Квитанція `--transition-failed-prewriter` узгоджена з першою операцією і станом після переходу |

A3b ведеться окремо до Checkpoint A. Перевірки на встановленій версії
виконуються послідовно. Докази Source не замінюють приймання Runtime.

| Порядок | Що розблоковує наступний крок | Що можна готувати паралельно |
| --- | --- | --- |
| 1. A2b · відомий збій writer | Для PLAN або EXECUTE доведено наслідок. Одна корекція в тій самій фазі потребує свіжого дозволу. Відмова зберігає стан | Звірка фактичного [відбору тестів](#тести--файли-без-явного-запуску) та підготовка входів B0 |
| 2. T2a → A1b · часткова підготовка | T2a завершено. A1b закрито 2026-12-22 за рішенням власника 2026-12-20: Source-доказ для підготовки початкового Journal, точного повтору та окремого захищеного старту (VALIDATION-F: 37 pass / 0 fail / 279 expects); `GAP-VIDA-RUN-PREPARATION-001` лишається чинним для звичайної підготовки без придатного intake. Умови T1–T8 нижче | Аудит [Rebind](#rebind--одне-правило-побудови-maintenancefencebinding) без зміни спільних предикатів |
| 3. A4 → B0 · окремі цикли | A4-L проводить історичне читання через відновлення роботи після паузи перед активацією rollover. A4-I має Source-доказ відновлення init за чинним наміром, кваліфікація Runtime відкрита. B0 завершено. B1 повторно відкривається лише за втрати доказу | Аналіз [часу підготовки Windows](#windows--час-підготовки-stopped-source) за готовими звітами |
| 4. Checkpoint A → B2 | Профілі, звичайна задача, числова кваліфікація та незалежна звірка recovery прив’язані до однієї встановленої версії. До завершення B2 Source заморожено | Перевірка квитанцій і проєктування наступних змін без запису в Source |

Перший доказ A4-L відтворює [відновлення після паузи](../src/orchestration/resume-paused-local-work.ts)
за звільненими квитком, claim і записом release. CAS та перевірка конкурентів
залишаються на активному Ledger. Для автоматичного rollover за порогом
спочатку визначається резерв для завершення вже допущених робіт і безпечний перехід під maintenance fence.

**Після B2** перша незалежна зміна — [CLI recovery](#cli-recovery--спільні-перевірки-ідентичності-та-версій).
У поточному пілоті працює один виконавець над однією підзадачею. Паралельні колонки описують
незалежність робіт. Спільні файли, збірку, індекс і важкі перевірки використовувати
послідовно. Кожна поставка має власний цикл. [Порядок і тригери](../../../.agent/work/agent-flow-reactualize/S1-order.md)

| Незалежний напрям після B2 | Залежності й результат |
| --- | --- |
| CLI та Host | CLI recovery входить у [примітиви перевірок](#контракти--єдині-примітиви-перевірок). Після стабілізації перевірок звіту → [Host і Journal](#host--відокремити-звірку-результату-з-journal) → CAS і digest. Зміни спільних CLI-файлів послідовні |
| Runtime 3–5 | Окремо кваліфікувати clean-init, config/context і CLI parity. Вилучення V1 чекає рішення власника. [Читання конфігурації](#конфігурація--відокремити-читання-ресурсів-від-складання-моделі) та шлях SKILL.md належать Task 4. Розрив plan/resume чекає контракту config |
| Якість і борг | Відбір тестів → зв’язок сценарію з функцією → незалежна звірка результату. Для [типів](#pre-commit--типи-аргументів-результатів-і-записів) брати одне джерело даних та його споживачів. Windows і [аудит Host](research/testing/refactoring-baseline.md) можуть готувати окремі докази |
| [Execution Catalog](plans/execution-catalog-and-teams.md) | Після рішення про старт і Task 0 → кваліфікація та поставка 1 → 2 → 3 → 4. Для 5 потрібні контракт ролей і чинна lease. Контракти 5 відкривають 6. Після 6 окремо готувати докази 7 і 8, для 8 потрібна також 2 |
| Завершення Catalog | 4–8, T2b-wholesale, інвентар repair і terminal/no_pending для всієї групи → 9 → незалежна кваліфікація 10. Етап E має власний тригер QC-11 |

[Powers](#powers) веде власну чергу. [Plugin](#plugin) не має окремої поставки в цьому плані.

**Межі роботи.** Під час поточного циклу відкриті лише причинні блокери й
підготовка доказів. Між Checkpoint A та B2 Source незмінний. Планові зміни
Agent належать періоду після B2. Збіги з T1–T8 мають одну реалізацію.
Перший незалежний кандидат — [CLI recovery](#cli-recovery--спільні-перевірки-ідентичності-та-версій).
Код, що підлягає видаленню, не потребує дедуплікації. Зміни формату,
повноважень і допустимих входів мають окреме обґрунтування у специфікації.
S — локальна зміна, M — кілька споживачів, L — кілька перевірних результатів.
Шляхи Agent відносні до `packages/agent`. Для [тестів без явного запуску](#тести--файли-без-явного-запуску)
потрібен доказ фактичного виконання, включно з `configured-context.test.ts`
та `recover-issued-source-report-cli.test.ts`.

#### Runtime Task 6 — профілі, поставка і звичайна задача

**Критерій P0.** Докази профілів і звичайної задачі стосуються однієї поставленої версії.
Окремі відкриті докази — операції того самого запуску `--recover-failed-prewriter-owner`
і `--transition-failed-prewriter`, числова кваліфікація та незалежне підтвердження
меж відновлення. Відсутність доступу споживача до activated unobserved recovery
залишається питанням специфікації поза P0. Технічна поставка не дає приймання.

**Generic-механізми (R4-аналіз, валідовано Ember+Codex).** Фінальний список із [generic-mechanisms.md R4](../../../.agent/work/agent-flow-reactualize/generic-mechanisms.md):

1. **T1 — P1, всередині A1b як denial-test робота** (спільний `expectRowsUnchanged`; не standalone pre-A1b і не A2b-closeout ride). Реалізовано 2026-12-22 у `132af50f6`: `tests/helpers/agent-host-row-snapshot.ts` динамічно перелічує всі `agent_host_*` таблиці зі стабільним порядком і збереженням наявності таблиць; `historical-corrective-rebind.test.ts` мігровано з локального `rawRows` (17 викликів, 2 denial-хелпери). HCR-сюїт: 11 pass / 0 fail / 272 expects.
2. **T2a — P1, після A2b, перед/разом зі стартом A1b, лише докази** (аудит binding-relation; сам по собі реалізації не авторизує). Доказ 2026-12-22 на `95d34a20c`: 22 виклики `validateWorkSessionBinding` (2 з lineage, 3 недосяжні без `corrective_execution`, 17 lineage-capable без resolved-контексту) і 3 no-lineage `...AndReturnCorrectiveAuthority`; `successorJoined` — justified-documented (prerequisites Host-reader); драфту A1b немає, тригер T2b-narrow оцінюється на старті A1b. Запис: `.agent/work/t2a-binding-relation-audit-20261222/WORK.md`.
3. **T2b-narrow — P1 умовно, всередині A1b лише за тригера ≥3 A1b-touched сайтів ПОНАД власні нові сайти A1b АБО продемонстрованого parity-дефекту, ПЛЮС підтвердженої S-дельти для consumer API АБО явного рішення власника spec, що незмінений (byte-identical) предикат + новий consumer API є внутрішнім**; інакше виходить у T2b-wholesale, зберігаючи context-builder slice там, де A1b торкається цього assembly (спільний receipt/identity/attempt/Work context-builder для `source-preflight-operations`).
4. **T5a — P2, після B2** (ніколи між Checkpoint A і B2).
5. **T7 — P3 умовний backlog, після B2, лише якщо відтворене дублювання є залишковим шляхом stale-version (remaining stale-version path)** (ніколи між Checkpoint A і B2).
6. **T4-residual+T3 (злиті) — P2, після B2, осі окремо** (custody route / observation origin / receipt proof / correction disposition); виняток: мінімальна перевірка в A1b, лише якщо затверджений дизайн A1b використовує stopped-writer capture.
7. **T2b-wholesale — P2, після B2, завершення до Catalog Task 9.**
8. **T6 — P3, разом із Catalog.**
9. **T5b — P3, Catalog Task 6 (design/fixtures), Task 9 live.**
10. **T4a — P2, після B2 за замовчуванням; в A1b лише коли ОБИДВІ умови: підтверджена робота A1b над пакетом/selector потребує classifier І S-gate A1b це покриває.**
11. **T8 — P2, після B2 за замовчуванням; в A1b лише коли підтверджений контракт A1b partial-preparation потребує mechanics map на його boundary sites.**

[Умови циклу](#черга-виконання-agent) визначають порядок. B1 має доказ закриття в S1.
Уніфікація формату denial поза обсягом. Capture-derivation уже має спільний
власник `verifyWriterCaptureReceipt`.

Локальна кваліфікація цієї пари зберегла незапечатаний архів у стані `UNKNOWN`. Операція лишається для інспекції. Публічна поставка має власні квитанції у [стані поставки](#current-delivery-state). [Локальний стан](../../../.agent/work/task6-producer-timeout-r175/qualification-readback.json)

#### P1 — Єдиний архітектурний контур тестування Agent Runtime

Парна зміна діє з першої підзадачі Task 6. P1 після етапу B
стосується спільної інфраструктури вимірювання. Порядок P0 зберігається.

1. **Task 6.** Для першого відкритого AC, що змінює перехід команди,
   змінити рішення в коді та звести приклади переходів у типізовану таблицю
   або незалежну модель. Зберегти реальну перевірку restart і відмови.
2. **Кожна наступна підзадача.** Розділяти за поведінкою. Для CLI винести
   рішення з I/O та скоротити дубльовані запуски процесу. Для Host поєднати
   зміну транзакції з перевіркою CAS, replay і збою на межі запису.
   Для конфігурації поєднати зміну схеми з генератором і негативними межами.
3. **Спільна перевірка P1.** Зв’язати файл, функцію, сценарій тесту й результат перевірки через один спільний AST-інвентар і чинний реєстр контурів. Надати один перегляд стану для обраного обсягу змін. [AST-інвентар](../tooling/function-inventory.ts) · [Аудит сценаріїв](../tooling/test-function-audit.ts) · [Реєстр контурів](../tooling/mutation-partitions.ts) · [Правила доказів](../TESTING.md#evidence-and-quality-gates)
   Зіставити ревізію, хеші, запущені сценарії й фактичний результат у
   [чинному перегляді](../tooling/contour-progress-cli.ts). Вимірювати час,
   дублювання й виявлені дефекти на однакових входах. Не вводити квоти.
4. **Закриття.** Підтвердити склад запуску, збережені відмови й еквівалентність
   замін. За втрати сигналу повернути попередню перевірку та залишити AC відкритим.

##### Coverage і CRAP — обов’язкові докази без дублювання тестів

[Дослідження](research/testing/minimal-tests.md) і [контракт кваліфікації](../TESTING.md#evidence-and-quality-gates)
визначають різні питання. Coverage показує виконані ділянки. CRAP поєднує
складність і покриття функції. Здатність виявити дефект потребує окремого доказу.
[Звіт задачі](../tooling/git-quality-hooks.ts) сам по собі не закриває
[coverage](../tooling/coverage-gate.ts), [CRAP](../tooling/crap-gate.ts) чи
[кваліфікацію продукту](../tooling/quality-final.ts).

| Коли | Мінімальний обсяг | Що блокує закриття |
| --- | --- | --- |
| Кожна підзадача | Один AC → змінені функції й залежні споживачі → наявна або нова перевірка. Для змін лише в деклараціях типів без зміни виконуваного коду достатньо статичної перевірки за TESTING | Пропуск виконуваного коду, який потребує перевірки, порожній запуск або застарілий звіт |
| Скорочення тестів | Для кожного вилученого випадку відома перевірка, яка виявляє той самий дефект. Для критичних змін потрібна дозволена цільова мутація або доведене еквівалентне виявлення | Втрачено окремий сценарій відмови, CAS, persistence, authorization чи UNKNOWN. Відновити попередню перевірку |
| Кваліфікація функцій | Зіставлені функція, ризик, покриття і чинний фіксований бюджет. За перевищення CRAP спочатку відокремити складне рішення від I/O або закрити конкретну неперевірену гілку | Відсутня функція, невідповідний знаменник, перевищений бюджет або регресія відносно baseline |
| Кваліфікація продукту | Повна належна матриця на поточних входах та незалежна перевірка. Цільовий результат має окремий статус | Частковий звіт видано за повний, втрачено платформу, кампанію чи походження даних |

**Черга впровадження**

1. **B0 · завершено.** Кампанія на `c8855d18e` прийняла справжні coverage
   і frozen CRAP для `bun-cli-installer` та відхилила підміну метрик в обох
   звітах із перебудовою історії. Окремо відхилено підміни хешу бюджету,
   обґрунтування й ліміту. Усі чинні ліміти збережено.
   Повна кваліфікація потребує окремого повного бюджету в HEAD.
   [Докази B0](../../../.agent/work/task6-crap-reviewed-ceiling-r233/WORK.md)
2. **Після B2 · P1.** У спільному перегляді з пункту 3 вище показати окремо
   результат задачі, coverage, CRAP і доказ виявлення. Перевірити відмову при
   зміні хешу Source, підміні звіту або втраті функції після декомпозиції.
   Не переносити старі показники на нові функції без звірки відповідності.
3. **Пілот після звірки.** На одному наборі сценаріїв відновлення порівняти попередні
   приклади й компактну матрицю на тих самих байтах продукту та входах.
   Зіставити відмови, побічні ефекти, покриті гілки, CRAP, час і кількість
   запусків CLI. Залишити реальну межу запису. Дублікати прибрати лише
   за еквівалентного захисту. Квоти на кількість тестів або відсоток скорочення немає.


Coverage, frozen CRAP, мутації й поставка мають окремі відкриті зобов’язання.
Історичний CONTOUR-STATUS з core-runtime-reactivation не підтверджує поточний
стан. Попередні FAIL, BLOCKED та UNKNOWN збережені. Попередні виміри й посилання
на квитанції доступні в Git за ревізією 4853aa12b.

**Гейти розробки Agent**

| Межа | Умова готовності |
| --- | --- |
| Бутстрап і декомпозиція | Один AC, власник і спостережувана регресія |
| [Мінімізація тестів](../TESTING.md#test-minimization) | Парна зміна пройшла `quality:task`. Рев’ю підтвердило зв’язок із критерієм приймання й захист після скорочення |
| [Knip](../knip.config.ts) | Немає невикористаних входів, експортів і застарілих приглушень |
| [Oxlint](../oxlint.config.json) | Нуль діагностик без послаблення правил |
| Типи, формат, AST | Перевірені ті самі байти, включно з кореневим tooling |
| Чисті рішення | Відсутні приховані ефекти через залежності |
| Цільові тести | Ненульове виконання потрібних сценаріїв на відповідній платформі |
| Property, model, fuzz | Незалежний критерій і відтворюваний контрприклад |
| Coverage і CRAP | [Незмінні бюджети, перевірка походження та повноти](#coverage-і-crap--обовязкові-докази-без-дублювання-тестів) |
| Мутації | За наявності дозволу підтверджено виявлення тих самих дефектів |
| Поставка | Квитанції артефакту і встановлення відокремлені від приймання |

**Карта контурів**

[Реєстр](../tooling/mutation-partitions.ts) визначає склад і режим кожного контуру.
Умови нижче належать підзадачі, яка змінює відповідну поведінку.

| Група | Очікуваний доказ |
| --- | --- |
| Ядро і час | Межі часу відтворювані, після відмови немає ефекту |
| Конфігурація | Допустимі значення проходять, відсутній або неоднозначний профіль відхилено |
| Зовнішні контракти | Round-trip збігається з незалежним еталоном, перевірені розмір і невалідний ввід |
| Повноваження | Недозволена дія зупиняється до запису |
| Host і сесії | CAS захищає від конфлікту двох записів, журнал узгоджений після restart |
| Життєвий цикл | Застарілий fence, чужа прив’язка й зміна джерела блокують перехід |
| CLI | Маршрут, код виходу, потоки виводу й фактичний ефект відповідають контракту |
| Ініціалізація | Повтор після переривання до або після запису не дублює ефект |
| Відновлення | Втрата ACK зберігає UNKNOWN і блокує повтор |
| Докази | Чужа, відсутня, неоднозначна або застаріла квитанція відхилена |
| Документація | Застарілі посилання і відсутні обов’язкові файли виявлені |
| Оновлення | Дані відновлюються з ізольованого образу |
| Поставка | Маніфест, артефакт та встановлена версія узгоджені |
| Файлова система | Нативні докази для обох ОС охоплюють блокування, посилання та конфлікти |
| Експорти | Публічний API сумісний з типами споживачів |

#### Host maintenance — Work-read і recovery guards

**P1 · S · повторні читання прибрано в Source; лишилася звірка закриття.** Планування, інспекція, звільнення fence та перевірка міграції використовують Work з поточної транзакції. Вимірювання 0/1/100 Work і збережені Linux-таймаути наведено у `.agent/work/vida-open-queue-20261125/host-work-read-candidate/`. [Технічний борг Agent](#remaining-work-outside-the-implementation-plan)

1. Прив’язати перевірений Source до нативної поставки через чинного власника — **закрито перевіркою A0/B1**: `51cd8a6e`, `2ea7707a`, `52082b35` є предками `a64f7283`, а квитанції поставки v0.1.32 прив’язують цей коміт до нативних артефактів ([докази A0/B1](../../../.agent/work/agent-flow-reactualize/a0/b1-source-native-link.md)).
2. Контролі 0/1/100 Work підтвердили точний повтор held token і свіжу відмову після зміни Work під час перевірки дозволу на звільнення. У трьох Linux-повторах для кожного розміру після завершення звільнення й GC проба не виявила живих декодованих Work у кандидата.
3. На Source `032814cd` Linux відхилив прострочений повтор за 2,58 с при ліміті 5 с. Усі 17 тверджень і чотири суміжні сценарії пройшли. Робочі каталоги фікстур розміщено в tmpfs. [Відмова](../../../.agent/work/t6-stale-retry-r57/vida-stale-retry-r57-9txgblos/stock-verification.json) · [Суміжні сценарії](../../../.agent/work/t6-stale-retry-r57/vida-no-effect-r57-9g1m3nhi/neighbor-verification.json)
4. На 100 Work у перевіреному Source кількість читань переліку таблиць історії скоротилася зі 100 до одного за транзакційний обхід. Звільнення fence робить окремі читання до й після перевірки дозволу. Повтор відхиляє пошкоджений запис у новій таблиці зі збереженням fence. [Контролі](../../../.agent/work/t6-stale-retry-r57/history-windows.stderr)
5. Узгодження Host читає maintenance fence один раз за транзакцію імпорту, відкриття або відновлення. Контролі підтвердили скорочення з двох SQL-запитів до одного, порядок відмов, відкат імпорту й точний повтор. Два Windows-тести TaskSource звіряють канонічні ключі ресурсів за спільним контрактом. [Host](../tests/bun/host-state.test.ts) · [TaskSource](../tests/bun/task-source-resource-transition.test.ts)
6. Звільнення власника завершеного Source та відхиленої поставки використовує спільний знімок Work, Ledger і Journal. Транзакція відхиляє зміну версії Journal після знімка. Перевірено точний повтор і збереження чужих прав. [Перевірки](../../../.agent/work/t6-owner-release-r78/WORK.md)
7. Перевірки початкового й налаштованого продовження Runtime використовують один знімок Work і Ledger для історії. Контроль зі справжнім Journal зафіксував 6 → 4 точкові SQL-читання на одну перевірку Runtime. Нативний producer повторно використовує вже перевірений знімок поточної транзакції. [Перевірка](../tests/runtime-package-access-reuse.test.ts)
8. **Закриття.** Пункти 1–7 — результати без відкритого кроку (аудит 2026-12-13). Звірити лічильником SQL на поточному Source ціль [дослідження](research/testing/refactoring-baseline.md): три вибірки Work на нове захоплення fence замість 3 × (1 + N). Якщо ціль досягнуто, перенести запис до [завершених](#completed-dependencies-and-merged-queue-entries); інакше назвати залишок.

#### Agent–Powers runtime — AC-37, AC-39 і .vida

**P1 · окремий Agent-owned scope.** [Powers acceptance](../../powers/docs/acceptance.md) · [Runtime decision](decisions/work-items/runtime-first-development.md)

1. Визначити owner і точну scope для UI/human acceptance, похідного індексу та `.vida` cutover. Звірити залежності кожної зміни окремо.
2. Для AC-37 перевірити стан очікування відповіді користувача. Для AC-39 — відновлення з нормативних source та external references.
3. Для storage cutover підготувати inventory, backup і recovery через чинний owner до окремого дозволу. Записати виконані докази в їхніх AC.

#### Agent–Codex — єдине правило шляху до SKILL.md

**P1 · M · у межах Runtime Task 4.** Предикат `.codex/skills/<id>/SKILL.md` має три копії. [runtime-config](../src/config/runtime-config.ts) (рядок 1514) і [configured-context](../src/orchestration/configured-context.ts) (рядок 64) відхиляють будь-яке `..`. [runtime-config-rebind](../bin/runtime-config-rebind.ts) (рядок 1089) перевіряє лише регулярний вираз, а клас `[A-Za-z0-9._-]+` приймає і `a..b`, і цілий сегмент `..`: rebind пропускає `.codex/skills/../SKILL.md` (аудит 2026-12-13). Чи доходить такий шлях до читання файла, треба встановити через публічний сценарій.

1. Перевірити чинний контракт `.codex/skills/<id>/SKILL.md` за [runtime-config-yaml.test.ts](../tests/runtime-config-yaml.test.ts). Перенести спільний предикат в Agent, зберегти повторну перевірку перед читанням та окремі повідомлення кожного виклику. Зафіксувати, як обробляються збережені записи rebind.
2. У [configured-context.test.ts](../tests/configured-context.test.ts) та `runtime-config-rebind.test.ts` перевірити правильний ID, `a..b`, сегмент `..`, неправильний регістр і роздільник. Підтвердити відмову до читання неприйнятного шляху й незмінність байтів, digest та `ConfiguredContext/v1` для валідного. Звірити виконання обох файлів у штатному наборі, усунути прогалини в його складі.

#### Execution Catalog Task 1 — YAML і завершення кваліфікації

**P2 · кандидат, залишкові перевірки відкриті.** Структурна частина поставлена у v0.1.23. В ізольованому checkout зафіксовано 88/88 baseline тестів, 3 Killed, 4 Survived, 1 UNKNOWN і 645 не запущених мутантів. Коміту `f9bf852c` у цьому репозиторії немає (`git cat-file -e` повертає 128), тому кандидат звіряти за збереженими входами робочого запису. На поточному main цільові набори контракту, компілятора й `workflow-plan-contract` дали 50 проходжень (аудит 2026-12-13); з 88/88 це не порівнюється. Поточний цикл поставки — Runtime Task 6. Локальні докази у `.agent/work/vida-open-queue-20261125/WORK.md`. [План Task 1](plans/execution-catalog-and-teams.md#task-1--typed-final-contracts-and-finite-compiler-obligations)

1. Звірити фінальний кандидат із поточним Source та зберегти докази точного контуру, зокрема Killed для 276 і Survived для 210.
2. Долучити збережену регресію `decision_equals` під час інтеграції YAML-кандидата з `transitions`. Ізольований прогін прийняв валідний вхід за схемою та відхилив паралельного producer, нащадка й producer, доступного лише через correction. Поточна інтеграція використовує `edges` і `required_after`. Окремо оцінити мутанти діагностичних рядків проти контракту. [Контроль](../../../.agent/work/vida-open-queue-20261125/catalog-task1-forward-ancestry/decision-producer-reachability/run-20261130T012645171472Z/result.json) · [Тестовий патч](../../../.agent/work/vida-open-queue-20261125/catalog-task1-forward-ancestry/forward-ancestry-test.patch)
3. Виконати три цільові набори з чинним лімітом і перевірити точне покриття та frozen CRAP на нових байтах.
4. Після окремого дозволу на точну нову ревізію перевірити mutation contour. Зафіксувати фактичний результат кожного мутанта.
5. Прийняти незалежні Code/Static докази і провести власний цикл інтеграції та доставки.

#### Execution Catalog Task 2 — merge, provenance та enablement

**P2 · чекає поставки Task 1.** Підготовлені випадки disabled update, provenance conflict і custom rebind. [План Task 2](plans/execution-catalog-and-teams.md#task-2--local-catalog-merge-provenance-and-enable-semantics)

1. Виконати [Task 0](plans/execution-catalog-and-teams.md#task-0--freeze-the-execution-boundary-and-causal-prerequisites) як передумову. Зафіксувати доставлений parser, schema, fixtures і належних callers.
2. Підтвердити RED для disabled update, конфліктів ключа/походження й вибіркового full-fork rebind.
3. Реалізувати чистий merge і точний provenance без ефекту при редагуванні чернетки.
4. Перевірити байти компонентів, негативні сценарії, детермінізм і focused suites.

#### Execution Catalog Task 3 — layout і фізичне storage

**P2 · заплановано після Task 2.** [План Task 3](plans/execution-catalog-and-teams.md#task-3--decouple-document-layout-from-physical-storage-without-db-relocation)

1. Зафіксувати ідентичність DB та байти Work/Journal до compose/split.
2. Підготувати випадки traversal, чужого root, ambiguous DB і забороненої релокації.
3. Перевірити чистий codec і явне storage binding. Оформити результати у disposable proof для Task 4.

#### Execution Catalog Task 4 — atomic repair і config activation

**P2 · чекає Task 3.** [План Task 4](plans/execution-catalog-and-teams.md#task-4--temporary-atomic-repair-checkpoint-and-exact-config-activation)

1. Прив’язати plan до bytes, DB/root identity, consent, bundle, CAS і maintenance generation.
2. Перевірити втрату відповіді й переривання на кожній межі publication. Невідому комбінацію залишити у її recovery owner.
3. Перевірити відмови для pending/UNKNOWN, чужого token і застарілого плану.
4. Підготувати qualified checkpoint, exact replay і `no_pending` як вхід Task 9.

#### Execution Catalog Task 5 — actor classes і immutable work bindings

**P2 · заплановано.** Перед зміною `host-state.ts` звірити активний writer Doc/Host та свіжу lease. [План Task 5](plans/execution-catalog-and-teams.md#task-5--authenticated-actor-classes-and-immutable-workplan-bindings)

1. Зафіксувати actor/route/Cedar контракт, єдиного writer і boundaries конфігурованих профілів.
2. Підготувати відмови для чужої identity, stale policy, disabled role, різного route/level та спроби другого writer.
3. Звірити digest bindings на issue/report/restart із scoped Host тестами. Live enforcement переходить до Task 9.

#### Execution Catalog Task 6 — teams, граф і deterministic restart

**P2 · заплановано після потрібних contracts Task 5.** [План Task 6](plans/execution-catalog-and-teams.md#task-6--three-executable-teams-fixed-graph-and-deterministic-restart)

1. Зафіксувати generic Compact/Standard/Extended та fixed VIDA графи й expected roster для кожного рівня.
2. Перевірити гілки, join, correction limits, UNKNOWN і незалежність writer/review/test.
3. Закрити й відкрити Mastra та Host. Звірити digest, відмову при drift і відсутність повторного issue після lost ack.
4. Передати перевірений prospective граф Task 9 для live wiring.

#### Execution Catalog Task 7 — actual delivery і target verification

**P2 · заплановано після Task 6.** [План Task 7](plans/execution-catalog-and-teams.md#task-7--registered-actual-delivery-and-target-verification)

1. Зафіксувати registered adapter, identity target, consent і підставу кожного terminal outcome.
2. Виконати delivered-but-ack-lost fixture з єдиним effect і незалежним readback exact operation.
3. Перевірити failed, UNKNOWN, foreign readback і unauthorized restore. Передати proof Task 9.

#### Execution Catalog Task 8 — CLI, init і package closure

**P2 · заплановано після Task 2 і Task 6.** Крок 1 використовує семантику fork/rebind/update/enable з Task 2, а вихід plan показує граф Task 6. [План Task 8](plans/execution-catalog-and-teams.md#task-8--public-configinspecthelp-and-package-closure)

1. Перевірити typed list/inspect/fork/rebind/update/enable та схеми strict CLI. Вихід plan має показати target, roster і graph.
2. Кваліфікувати fresh і repeat init з усіма 13 документами, коректним default route та збереженням custom/disabled.
3. Звірити наявність schemas/templates/raw helpers у SDK і standalone. Підготувати live wiring для Task 9.

#### Execution Catalog Task 9 — cutover і вилучення legacy

**P2 · після Task 4–8 і terminal/no_pending у всьому cohort.** [План Task 9](plans/execution-catalog-and-teams.md#task-9--final-cutover-caller-migration-and-removal-of-temporary-legacy-paths)

1. **Передумова · M.** Фінальні модулі каталогу залежать від legacy `runtime-config.ts`. [execution-catalog](../src/config/execution-catalog.ts) імпортує `RuntimeConfigError`, `parseRuntimeConfigDocument` і `snapshotRuntimeConfig`, а [execution-routing](../src/config/execution-routing.ts), [workflow-obligations](../src/orchestration/workflow-obligations.ts) і [test-plan](../src/orchestration/test-plan.ts) — `RuntimeConfigError`. `schemas/project-configuration.schema.json` посилається через `$ref` на `agent-runtime-config.v1`. Винести помилку, snapshot і спільні визначення схеми в нейтральний модуль до вилучення. Схему `routing` перевіряють два екземпляри Ajv (`parseExecutionCatalog` і `resolveExecutionRoute`); залишити один скомпільований валідатор. `parseExecutionCatalog`, `resolveExecutionRoute` та похідні поки мають лише тестових споживачів: Task 9 їх підключає або вилучає.
2. Звірити весь cohort, beforeimages, фізичне storage та qualified bridge. Простежити фактичних callers за frozen map. Карта охоплює щонайменше `runtime-config.ts`, схему й шаблон `agent-runtime-config.v1`, `LEGACY_RUNTIME_CONFIGURATION_PATH` (9 файлів) і `readLegacyRuntimeConfiguration`, WeakMap `loadedConfigurationSources` у `project-paths.ts`, `runtime-initialization` v1 і v2, `legacy_project_id_map`, `assertLegacyWorkState`, `beginLegacyResearchPreparationRecovery`, `qualifyLegacySynthesis*`, legacy workflows шаблону та [repair-інструменти](#repair-інструменти--власник-і-умова-вилучення).
3. Перевести callers і live routing на один final format у межах погодженої активації.
4. Вилучити переведені legacy paths і тимчасовий repair після перевіреного cutover. Зберегти докази старих операцій.
5. Перевірити AST, package exports, resource inventory, старі формати як негативні сценарії та збереження історії.

#### Execution Catalog Task 10 — незалежна full-chain кваліфікація

**P2 · після Task 9.** [План Task 10](plans/execution-catalog-and-teams.md#task-10--independent-proof-native-delivery-and-full-chain-acceptance)

1. Прив’язати незалежні Code/Security/Requirements review і tester до фінальних байтів.
2. Перевірити disposable full-chain для трьох рівнів і fixed VIDA, disjoint Work і shared-path contention.
3. Провести штатні Source assurance, native release і перевірку встановленого артефакта через власників.
4. Кваліфікувати погоджений cohort. Записати користувацьке acceptance за фактичним тестуванням.

#### Runtime Task 3 — залишкова кваліфікація clean-init

**P2 · поставлено, кваліфікація часткова.** [План Task 3](plans/runtime-project-model.md#task-3--clean-initarchiverepair-effect-owner) · [Нативні докази](#current-delivery-cycle)

1. Розкласти невиконані fault/recovery сценарії по наявних archive, retire і receipt owners.
2. Linux підтвердив відмову при зайнятому Host fence, точний CAS до захоплення fence та чотири сценарії C3. Повторне приймання Windows залежить від завершення в межах чинних 45 с і 180 с відповідно. Межу 180 с для fault-сценаріїв у Windows задає `CLEAN_INIT_FAULT_CASE_TIMEOUT_MS` з `36a823b1`; у Linux вона 120 с.
3. Закрити тільки доведений причинний GAP цільовими native перевірками й журналом. Зберегти старі FAIL/UNKNOWN.

#### Runtime Task 4 — залишкова кваліфікація config і context

**P2 · v1 активний, докази часткові.** [План Task 4](plans/runtime-project-model.md#task-4--configcontext-adoption-and-codex-identity)

1. Зібрати точні докази прийнятого product mapping і збереження фізичного storage.
2. Відпрацювати ширші recovery та refusal випадки на bound fixture.
3. Звірити решту full-suite і numeric доказів з актуальними inputs та повернути невизначеності відповідному owner.

#### Runtime Task 5 — залишкова CLI/native parity

**P2 · поставлено, підтверджені Linux PTY і Windows ConPTY.** [План Task 5](plans/runtime-project-model.md#task-5--interactive-initconfighelp-and-package-parity)

1. Звірити матрицю інтерактивного й explicit init, cancel та repeat з native receipts v0.1.23.
2. Позначити невиконані сценарії help/argument handling, package parity і recovery.
3. Запустити лише потрібні перевірки на чинному артефакті та записати платформу, args і фактичний exit.
4. **Спільна перевірка версії · M.** У [packageIdentityMatches](../bin/development-controller.ts) вираз допускає `01.2.3` та компонент поза межами safe integer. [parseReleaseVersion](../bin/local-release-artifacts.ts) і `stableVersionParts` у [rebind](../bin/runtime-config-rebind.ts) суворіші. Звірити [правила версій](system-specification.md#build-version-selection) і розділити випадки читання історії та допуску нового кандидата. Для рівнозначних перевірок виділити чистий парсер без завантаження SQLite чи процесу релізу. У `version-policy.test.ts` та `development-controller.test.ts` зафіксувати нуль, провідний нуль, переповнення і розбіжність маніфесту з Bun pin. Зміну допуску провести окремо від перенесення. Аудит 2026-12-13 знайшов ширше розходження: строгий вираз повторено у `bin/bun.ts`, `bin/install.ts`, `local-release-artifacts.ts`, `runtime-config-rebind.ts`, `git-quality-hooks.ts`, `pack-sdk.ts`, `coverage-cli-child.ts` і `tooling/agent/release-github-publication.ts`, нестрогий `^\d+\.\d+\.\d+$` — у `development-controller.ts`, `standalone-resources.ts`, `mutation-generation.ts` і `forward-update-prepare.ts`. Перенесення вести в межах [єдиних примітивів перевірок](#контракти--єдині-примітиви-перевірок).

Windows v0.1.29 відхиляє `configure --help plan` з `GAP-VIDA-CLI-001`.
Source використовує спільні декларації опцій у парсерах і довідці режимів
`configure` та `clean-init`. У WSL пройшли 37 тестів, зокрема матриця
публічних викликів довідки та відмова для файлового symlink. Встановлений v0.1.31 у Windows та WSL
повернув `exit 0` і точний склад параметрів для `configure --help plan` та
`clean-init --help inspect`.
[Результати](../../../.agent/work/runtime-cli-parity-r95/WORK.md)

Windows v0.1.29 не повернув діагностику дубльованого `--repository`
за 120 с. У Source `init` і `vida-agent-init` відхиляють некоректний
синтаксис до доступу до кешу. Коректний виклик зберігає повну перевірку
байтів. Встановлений v0.1.31 на обох платформах повернув usage і `exit 1`
для дубльованого параметра в обох командах до завантаження ресурсів.
Квитанції восьми викликів та перевірку стану фікстур збережено в кореневому
`.agent/work/task6-testing-contour-r121/installed-cli-parity-r159/`.
[Контролі запуску](../../../.agent/work/runtime-init-syntax-r96/WORK.md)

#### Installer — Windows rollback та offline isolation

**P2 · Windows-файловий відкат v0.1.31 підтверджено в ізольованій фікстурі.** [Матриця і докази](#qualify-installation-recovery-and-offline-resource-discovery)

1. У Windows пройшли встановлення v0.1.29, оновлення до v0.1.31, відкат після блокування квитанції та окремий цикл із видаленням. EXE та квитанція відновлені побайтово. Для фікстур підставлено `LocalAppData` і PATH.
2. Перевірити незмінений поставлений скрипт у відокремленому Windows-профілі з реєстровим PATH. Звірити байти, квитанцію та збережені дані проєкту.
3. Офлайн `install --check` v0.1.31 пройшов у zero-capability AppContainer. Cold і warm повернули `prerequisites_valid`. Зміна одного байта кешу дала відмову. Квитанція у кореневому `.agent/work/runtime-win-rollback-r98/offline-v031-r161-sDSObt/qualification.json`.
4. **Маніфест Windows · M.** У [install-windows.ps1](../tooling/install-windows.ps1) об’єднати локальну перевірку форми `VidaStandaloneBuild/v1`, target, імені EXE і SHA-256 у `Get-LatestNativeRelease` та перед заміною файла. Зберегти обидва виклики, перевірку версії вибраного релізу, розміру фактично завантажених і підготовлених байтів та версії після встановлення. Перевірити однакові приклади з [build-standalone.ts](../tooling/build-standalone.ts) через `standalone-identity-target.test.ts`, `install-toolchain.test.ts` і `windows-latest-install.fixture.ps1`. Окремо підмінити кожне поле. Перевірити відмову до заміни або точне відновлення попередніх байтів після неї. Інсталятор залишається автономним.

#### Agent quality — whole-product докази

**P2 · кваліфікація на актуальних байтах відкрита.** [Відкриті сценарії](#close-whole-product-development-quality-debt) · [Правила доказів](../TESTING.md)

1. Звірити Source зі звітами coverage і frozen CRAP за [критеріями кваліфікації](#coverage-і-crap--обовязкові-докази-без-дублювання-тестів). Вказати змінені входи та які докази втратили чинність.
2. Відпрацювати Windows symlink/EPERM, фізичні filesystem races і native close/failure injection у scoped fixtures.
3. Підтвердити process closure і SDK lock custody зі своїми receipts.
4. Відтворити pre-push у linked worktree. Ізолювати Git-середовище fixture та перевірити збереження конфігурації основного репозиторію. Два запуски зафіксовано у `.agent/work/p0-task6-profile-rebind-20261126/push-and-merge.readback.json`.
5. Mutation запускати для окремо дозволеного contour і commit. Звірити числові результати й решту GAP.
6. **Збірка SDK у чистому дереві · M · B9.** У Windows залежності можуть опинитися в корені workspace. [Формування SDK](../tooling/build-package.ts) прив’язує `node_modules` пакета до тимчасового знімка і запускає `typescript/bin/tsc` з нього. Перевірено обидва варіанти на одному патчі. Залежності в корені workspace залишили знімок без TSC. Залежності в пакеті дали успішну збірку, побайтовий збіг обох lock-файлів і 18/18 тестів контролера й очищення. Звірити розташування за [Windows CI](../../../.github/workflows/agent-native-delivery.yml), виявляти відсутній компілятор до випуску декларацій та називати відсутню передумову. Не підбирати інший TSC через PATH. Підтвердити збірку за власним lock пакета, рівність `dist/portable/bun.lock` і `bun.lock`, `sdk-formation-capture.test.ts` та `development-controller.test.ts` на свіжих виходах.
7. **Pre-commit у Windows.** Залежності workspace можуть посилатися за межі [знімка індексу](../tooling/staged-git-snapshot.ts). Так відтворено `ENOENT` для `@babel/parser`. Пакетне встановлення за [TESTING](../TESTING.md) із `packages/agent/bun.lock` дозволило дійти до Oxlint. У `c74d17ea` [хук](../tooling/knip-precommit.ts) пояснює, який пакет і версія потрібні. У межах B9 перевірити, що підготовка залежностей для збірки й pre-commit однакова. На чистому індексі зберегти вихід кожного етапу та підтвердити незмінність індексу в `knip-precommit.test.ts`.
8. **Цикли імпортів.** Спочатку підтвердити цикл на чинному графі імпортів значень. Звірити його із задачами [Host](#host--відокремити-звірку-результату-з-journal), [конфігурації](#конфігурація--відокремити-читання-ресурсів-від-складання-моделі) та [Configure](#configure--розірвати-взаємний-імпорт-plan-і-resume). Додатково звірити ребра [передачі сесії](../src/orchestration/persistent-session-handoff.ts) і підготовки запису. Для кожного виправлення перевірити статичні імпорти значень, завантаження з обох точок входу в чистому процесі й відповідні сценарії відновлення.

**Архітектурний борг.** [Baseline](../lint-hash-baseline.json) містить відомі порушення. Зелений хук означає проходження гейта для конкретного знімка. Для вибору задачі перевірити залишок за правилом і файлом. Директиви в коді обліковувати окремо. [Стратегія v4 і v5](../../../docs/reports/Прискорення%20чистки%20архітектурного%20боргу.md).

Для кожного пакета змін звіряти той самий набір файлів і правила до та після. У `packages/agent` команда `bun run lint:anti-slop` перевіряє робоче дерево. Окремо перевіряти індекс через хук. Критерій закриття кожної групи — нуль спрацювань її правил, відсутність нових помилок і проходження відповідних тестів без послаблення правил.

#### T3 Workflows — spike-и host adapter (L1 і одинична видача writer)

**Spike-и — достроково як докази, вмикання — після flow.** Spike-и T3 можуть іти до завершення агентського flow як підготовка доказів за умовами поправки 2026-12-11 до рішення 6 (без змін Source і без вмикання `t3`); будування/вмикання перемикача — за рішенням 17 після A+B і всіх передумов; Execution Catalog не гейтить (прийнятий ризик повторного базування після Catalog Task 9). Порядок P0 не змінюється. У режимі T3 усі агентські дії виконує T3 через брідж, runtime лише фіксує дії. P-позначка визначиться окремим рішенням про ранг після spike (рішення 6). [План](plans/host-integration.md) · [Рішення](decisions/host-integration/t3-workflows-adapter.md)

#### Windows — час підготовки stopped-source

**P1 · M · B6 у розборі тестів.** Бувають зупинки до першої продуктової перевірки. `beforeAll` має 60 с. У попередніх прогонах одна підготовка тривала близько 57,5 с, інша завершилася таймаутом. Причину для поточного зрізу ще треба локалізувати. [Контролер](system-specification.md#source-development-controller)

1. Перед порівнянням підтвердити свіжу [збірку SDK](../tooling/build-package.ts) та однакові хеші `bun.lock` і `dist/portable/bun.lock`. Розбіжність фіксувати як проблему вхідних даних прогону. Пройти [ensureContainedPackage](../tests/stopped-source-capture.test.ts) → [containedControllerFixture](../tests/contained-controller-fixture.ts) → [prepareDevelopmentController](../bin/development-controller.ts). Зіставити холодний і повторний запуски на тих самих байтах Windows. Записати тривалість install, snapshot, verify, вкладених кроків [кваліфікації](../tooling/development-controller-qualification.ts), exit, signal і останню завершену фазу.
2. Оптимізувати виміряний етап. Для читачів `dependencyEntries` порівняти навантаження, пікові відкриті файли та час. Зберегти порядок, SHA-256 усіх файлів, перевірку ідентичності, обробку посилань і завершення всіх читачів при відмові.
3. Готово, коли фільтр `public stopped capture preserves failure` та повторні повні прогони `stopped-source-capture.test.ts` укладаються в чинні бюджети. `development-controller.test.ts` виявляє підміну файла. Кожен споживач має власний корінь, збої й UNKNOWN зберігають докази.

#### Pre-commit — перевірка вхідних даних

**P1 · L · одна межа за крок.** Для `no-runtime-typeof` обрати фактичне спрацювання у [Host](../src/host-state.ts) або [CLI](../bin/run.ts). Той самий парсер і його тести належать одній задачі.

1. Знайти схему власника для кожної групи. Перевіряти вхід один раз на відповідній межі, передавати далі перевірене значення. Зберегти ліміти, точні ключі, порядок відмов і перевірку прав перед зміною стану. Не замінювати перевірку даних приведенням типу.
2. Звірити валідні запити, масиви замість скалярів, відсутні поля, некоректний JSON і незмінність стану після відмови в `run-entrypoint.test.ts`, `terminal-owner-release.test.ts` та `bun/host-state.test.ts`. Окремо обліковувати тести й інструменти, де межі відрізняються.

#### Pre-commit — типи аргументів, результатів і записів

**P1 · L · одна сім’я даних.** Почати з `no-unknown-parameters` або `no-unsafe-dictionary-type` у producer. Простежити повернене значення до споживача, включно з `no-known-value-widening`, `no-unknown-returns` і `no-object-parameters`. Вже переведений на схему `parseReleaseFileIdentity` повторно не планувати.

1. Почати з аргументів і результатів команд у [run.ts](../bin/run.ts), записів [Host](../src/host-state.ts) та [SQLite покриття](../tooling/coverage-cli-sqlite.ts). Використовувати контракт власника запису, виведення типів і точні варіанти результату. Зовнішні дані розбирати до доступу до полів. Зберегти відмінності між порожнім значенням, відсутнім рядком і помилкою читання.
2. У [рішеннях дослідження](../src/research-decision.ts) та фікстурах перевірити ланцюжки приведень. Будувати негативні приклади як фактично некоректні входи. Підтвердити перевірку типів, `run-entrypoint.test.ts`, `bun/host-state.test.ts` і тести відповідного споживача. Для тих самих входів звірити серіалізацію, digest і відмови.

#### Pre-commit — доступ через Reflect

**P1 · S · перевірити область.** Записи `no-reflect-get` у baseline стосуються генератора в `docs/research`. Звірити його належність до перевірки окремо. Для пакетних тестів відкривати виправлення тільки за відтвореного порушення.

1. Почати з `bun-toolchain.test.ts`, `project-upgrade-existing-storage.test.ts` і `bun/host-state.test.ts`. Для підміни окремого методу використати типізований spy та зберегти оригінальний отримувач виклику, аргументи й результат. Для динамічних ключів окремо встановити перелік дозволених властивостей.
2. Перевірити успіх, виняток, відмову Promise і відновлення оригіналу після кожного сценарію. Запустити файли окремо, потім попарно в обох порядках. Звірити число викликів і відсутність витоку підмін. Не експортувати внутрішній стан продукту для тесту.

#### Pre-commit — імена, читабельність і необов’язкові поля

**P2 · S · перевірити залишок.** Для `require-readable-spacing` звірити `observed-evidence-references.ts`, `runtime-timing.ts` і `mutation-evidence.ts`. Інші зміни нижче застосовні лише за фактичної діагностики.

1. Перейменувати локальні змінні за роллю в [CLI-тестах](../tests/run-entrypoint.test.ts) та [знімках сесії](../src/orchestration/session-engine-snapshot.ts). Окремо перевірити порожні рядки в [доступі до файлів](../src/config/safe-repository-access.ts) і `stopped-source-capture.test.ts`. Зберегти публічні назви та захищені перевірками конструкції.
2. Для умовного додавання полів у [Host](../src/host-state.ts) та [пакеті розробки](../src/orchestration/admitted-development-packet.ts) порівняти наявність ключів, порядок, JSON і digest для обох гілок. Відсутнє поле має лишитися відсутнім. Запустити `bun/host-state.test.ts` та `admitted-development-packet.test.ts`, форматування і повний профіль Oxlint.

#### CLI recovery — спільні перевірки ідентичності та версій

**P1 · S · перший незалежний крок після B2.** [Failed prewriter](../bin/recover-failed-prewriter-owner.ts) і [issued Source](../bin/recover-issued-source-report.ts) мають однакові тіла `isWorkIdentity`, `isStateVersion` і `hasRecoveryApplyVersions`. Виправлення однієї копії може змінити допуск лише для однієї команди. Аудит 2026-12-13: тіла AST-рівні, різниться лише тип предиката `isStateVersion`; дубльовано також `hasExpectedRecoveryEnvelopeKeys` і розбір `--mode/--project-root/--request`. [run-request-fields](../bin/run-request-fields.ts) уже експортує слабші `isWorkIdentity` і `isStateVersion` для `run.ts` — не посилювати їх неявно. Це перший крок [єдиних примітивів перевірок](#контракти--єдині-примітиви-перевірок).

1. Винести спільну перевірку полів JSON у внутрішній модуль `bin`. Залишити схеми, ключі зовнішнього запиту, діагностику та `inspect/apply` у командах. У [continue-initial-source](../bin/continue-initial-source.ts) вимоги до ID суворіші. Зберегти цю різницю.
2. Додати парну матрицю в `recover-issued-source-report-cli.test.ts` і `delivered-work-continuation.test.ts`. Перевірити перестановку ключів, зайві й відсутні поля, типи project IDs, межі revision, невалідний digest, нульову та від’ємну generation. Звірити вихід і стан Work/Ledger/Journal на кожній відмові. Перевірити, що обидва файли справді запускаються в CI. Залишається одна реалізація трьох перевірок.

#### Відновлення звітів — спільна перевірка властивостей запису

**P2 · S · обсяг звужено аудитом 2026-12-13.** [Completed](../src/orchestration/completed-source-report-recovery.ts) і [expired issued](../src/orchestration/expired-issued-source-report-recovery.ts) у `683a5a6c` повторювали `exactEnvelope`, `text`, `exactKeys` та `stateVersion`. На `a2b8c145` expired issued уже не має `exactKeys` і `stateVersion`: його `parseStateVersion` використовує `exactEnvelope` з перевіркою дескрипторів. Спільними лишилися `exactEnvelope` (у Completed — перевірка-твердження, в expired issued — копія з іншими повідомленнями), `text`≈`parseText` і `hash`≈`parseHash`, разом близько 20 рядків. У Completed `exactEnvelope` повторює цикл дескрипторів `exactDataProperties`. [Контракт відновлення](system-specification.md#completed-source-report-recovery)

1. Спершу злити цикл дескрипторів усередині Completed. Спільну перевірку для двох читачів виносити лише в межах [єдиних примітивів перевірок](#контракти--єдині-примітиви-перевірок). Перед зміною вкладених перевірок окремо встановити поведінку обох читачів для getter у `revision`. Зміну допустимих входів підтвердити за контрактом. Залишити списки полів, префікси помилок, умови завершення та повноваження у відповідному сценарії. Обидва вимагають додатної revision, тоді як попередній CLI-предикат перевіряє ціле безпечне число.
2. У `completed-source-report-recovery-cli.test.ts` і `bun/host-state.test.ts` покрити коректний повтор та відмову для змінених версій. На рівні об’єкта відхилити symbol, приховане поле і getter без його виклику. Перевірити незмінність усіх трьох записів та відсутність нових прав запису.

#### Rebind — одне правило побудови MaintenanceFenceBinding

**P1 · M · звірити з T2a та T2b до перенесення.** Винесення виконано 2026-12-22: спільна функція `fenceBinding` у `src/orchestration/rebind-fence-binding.ts` із TDD-тестом `tests/rebind-fence-binding.test.ts`; HCR звузив `Record` через `rebindFenceBindingPlan` (`failTransition` на невалідних полях); T2b — disjoint за T2a-аудитом. [Код операції](../bin/runtime-config-rebind.ts) і [перевірка історії](../src/orchestration/historical-corrective-rebind.ts) обчислюють однаковий `fenceBinding`: тіла байт-рівні (`runtime-config-rebind.ts:4451`, `historical-corrective-rebind.ts:299`). Розходження заблокує відновлення вже виконаної операції. `src` не імпортує `bin`, тому спільна функція живе в `src/orchestration` зі структурним типом параметра. [Відновлення після зміни конфігурації](system-specification.md#recovery-across-delivered-configuration)

1. Зафіксувати незалежний очікуваний `MaintenanceFenceBinding/v1` для відомого плану. Спільним зробити лише відображення перевірених полів плану в binding. Вхідні перевірки, доказ `released` і порівняння з фактичним Host лишити окремими. Залежність має йти з CLI в пакет.
2. `runtime-config-rebind.test.ts` і `bun/historical-corrective-rebind.test.ts` мають читати старий запис побайтово та блокувати окремі підміни project IDs, operation, selector, state, попередньої квитанції, target і bundle. Очікуваний результат тесту не будувати новим спільним кодом. Виконано 2026-12-22 у `836a4de94`: `tests/helpers/rebind-plan-substitutions.ts` перебирає сім однопольових підмін плану; `runtime-config-rebind.test.ts` звіряє binding із незалежно побудованим `MaintenanceFenceBinding/v1` і відхиляє кожну підміну на побайтово прочитаному записі; `bun/historical-corrective-rebind.test.ts` відхиляє кожну підміну через verifier. Targeted: RCR 5 pass / 82 expects (46.71 s), HCR повний 11 pass / 284 expects (115.07 s).

#### Host — відокремити звірку результату з Journal

**P1 · M · після стабілізації перевірок звіту.** [Host](../src/host-state.ts) імпортує `completed-source-report-recovery`, а той повертається до Host за `completedSourceJournalObservationMatches`. Ця пара входить у взаємозалежну групу Host в обох зрізах; на `a2b8c145` група має 19 модулів. `completedSourceJournalObservationMatches` за значенням імпортують сім модулів — `completed-source-report-recovery`, `final-assurance`, `admitted-development-packet`, `admitted-implementation-result`, `local-work-admission`, `suspend-local-work`, `terminal-assurance-evidence`, — а `run.ts` завантажує його динамічно. Перевести всіх споживачів без реекспорту з Host.

1. Відділити чисту звірку від сховища. Простежити `sessionJournalRetainedObservation`, `workIdentity` та обробку `expiredLeaseCompletedReportReason`. Перевести recovery і [final assurance](../src/orchestration/final-assurance.ts) на модуль без завантаження Host. Залишити транзакцію та перевірку актуальності в Host.
2. Довести відсутність обох зворотних імпортів значень. У `bun/host-state.test.ts` і `final-assurance.test.ts` перевірити звичайний і прострочений звіти, чужий issue, іншу спробу, lease, stage, request digest і підмінений результат. Відмова не створює новий запис, точний повтор повертає попередній результат.

#### Конфігурація — відокремити читання ресурсів від складання моделі

**P2 · L · у межах Runtime Task 4.** [runtime-config](../src/config/runtime-config.ts), [project-configuration](../src/config/project-configuration.ts), [project-configuration-rebind](../src/config/project-configuration-rebind.ts) та [initialization-record](../src/config/initialization-record.ts) утворюють групу з чотирьох взаємозалежних модулів. За what-if аудиту 2026-12-13 групу розбиває розрив двох ребер: `initialization-record` → `runtime-config` і `project-configuration` → `runtime-config`; `project-configuration-rebind` імпортує `runtime-config` лише як тип. [Правила ініціалізації](system-specification.md#initialized-project-layout-and-upgrades)

1. Спочатку відокремити читання схеми й створення знімка, які `initialization-record` отримує з `runtime-config`. Передати чинний доступ до пакета без повторного відкриття. Окремим кроком відділити `parseRuntimeConfigDocument` і перевірку моделі від вибору файлів, складання компонентів і перевірки rebind.
2. Перевести споживачів, звірити публічні експорти, перевірити завантаження з кожної точки входу в чистому процесі. Група розпадається без нових циклів. `runtime-config-yaml.test.ts`, `project-configuration-contract.test.ts`, `project-configuration-rebind-binding.test.ts` і `runtime-package-access-reuse.test.ts` підтверджують ті самі digest, відмову для чужої квитанції та збереження кількості відкриттів.

#### Configure — розірвати взаємний імпорт plan і resume

**P2 · M · після фіксації контракту config.** [init-configuration](../bin/init-configuration.ts) потребує `validateConsumerConfigurationOperation`, а [consumer-configuration-operation](../bin/consumer-configuration-operation.ts) імпортує побудову плану, відновлення та `consumerConfigurationProjectMappings`. Розбір збереженого журналу завантажує виконавця операції. Одного перенесення валідатора недостатньо: він викликає `consumerConfigurationProjectMappings`, тому спільний codec має містити обидва.

1. Відокремити типи запиту, перевірку мапінгу, журналу та frozen relocation від коду застосування. Обидва чинні модулі читають спільний контракт. Захоплення стану не імпортує apply/resume. Право змінювати файли залишається у виконавця.
2. `consumer-configuration-plan.test.ts`, `consumer-configuration-operation.test.ts` і `consumer-configuration-archive-recovery.test.ts` перевіряють свіжий план, pending і archive, зіпсовані base64/SHA, чужий workspace та межу 8 MiB з кінцевим LF для застосовних записів. Перевірити відмову до запису та точний повтор. Взаємного імпорту значень більше немає.
3. **Одна версія запиту й журналу · M.** [consumer-configuration-operation](../bin/consumer-configuration-operation.ts) читає й пише `ConsumerConfigurationOperation/v1` і `/v2`, а архів обирає за версією запиту. Умову вилучення v1 не записано, що суперечить правилу final-state. Записати власника й умову, перевести `configure` на v2, видалити v1-схему й гілки. Старий журнал отримує явну відмову.

#### Clean-init — вилучити V1-журнал

**P2 · M · потрібне рішення власника.** [V1-кодек](../bin/consumer-clean-initialization.ts) (444 рядки) не має споживачів у `src`, `bin` чи `tooling`: його імпортують лише тести та [mutation-partitions](../tooling/mutation-partitions.ts). Продукт пише лише V2, V1-планувальник уже вилучено. [init-core](../bin/init-core.ts) зберігає вбудований V1-witness (рядки 52, 82, 1836). Повтор `lexicalRoot`, `consistentPathCase`, `safePath` і `uniquePaths` у V1 та [V2](../bin/consumer-clean-initialization-v2.ts) зникає разом із V1, тому спільний модуль правил шляху не створювати (аудит 2026-12-13).

1. Власник вирішує, чи можуть у встановлених consumer-репозиторіях лишатися незавершені V1-журнали. Записати умову вилучення в [специфікації](system-specification.md), де V1-валідатор згадано як читача збережених записів.
2. Видалити модуль, `schemas/consumer-clean-initialization-operation.v1.schema.json` і `consumer-clean-journal.test.ts`, оновити `mutation-partitions`, `crap-gate-cli.test.ts` і `sdk-package-compatibility.test.ts`. Фікстуру `v1PendingBytes` у `clean-initialization-admission.test.ts` будувати без кодека. V1-журнал отримує явну відмову; `clean-initialization-cli.test.ts`, `consumer-clean-initialization-capture.test.ts` і `consumer-clean-initialization-apply.test.ts` проходять. Очікуване скорочення — близько 900 рядків.

#### Контракти — єдині примітиви перевірок

**P1 · L · після B2, поглинає CLI recovery і крок 4 Runtime Task 5.** Однойменні перевірки розійшлися за семантикою (аудит 2026-12-13). 14 визначень `isStateVersion`, `stateVersion`, `validVersion` і `parseStateVersion` у `src` та `bin` мають щонайменше чотири різні межі revision. 22 визначення `exactKeys` та споріднених функцій використовують то `Object.keys`, що пропускає symbol і приховані ключі, то `Reflect.ownKeys`. Строгий вираз версії має вісім копій, нестрогий — чотири ([Runtime Task 5](#runtime-task-5--залишкова-clinative-parity)). Список рівнів ризику `security`, `data_loss`, `migration`, `high` повторено шість разів у `source-preflight.ts`, `source-preflight-operations.ts`, `workflow-plan.ts` і `runtime-config.ts`. SHA-256 hex має понад 40 локальних обгорток, шаблон `[a-f0-9]{64}` — понад 250 копій.

1. Власник — [canonical-json-core](../src/contracts/canonical-json-core.ts), який уже має `isPlainRecord`. Додати `sha256Hex`, шаблон digest, `hasExactKeys` з явними варіантами строгості, розбір стабільної версії та список рівнів ризику. Слабші варіанти назвати окремо, а не посилювати неявно. До перенесення записати таблицю відмінностей.
2. Переводити споживачів родинами: спершу digest і версії, потім рівні ризику, `exactKeys` і `StateVersion`. Для кожної родини перевірити symbol, приховане поле, getter, revision 0 і від’ємну, провідний нуль і переповнення версії. Готово, коли на кожну семантику лишилася одна реалізація; зміну допуску вести окремо за [специфікацією](system-specification.md).

#### Pre-commit — регресії попереджень Oxlint

**Закрито · контроль регресій.** [Гейт](../tooling/knip-precommit.ts) із `--max-warnings 0` проходить. За нового попередження відкрити лише відповідну причину.

1. Усунути причину кожного попередження без вимкнення правила. Для `unbound-method` зберегти отримувач виклику.
2. Готово, коли `lint:anti-slop` дає 0 попереджень, а відповідні тести проходять.

#### Валідація — розбіжні перевірки кореня проєкту і знімка Source

**Розслідувано 2026-12-24: дефекту не підтверджено, код не змінюється.**

- Корінь: [project-mapping-contract](../bin/project-mapping-contract.ts) лише розбирає аргументи. `init` із керівним символом, `a.`, `a `, `con`, `ab~1` чи `.git` відмовляє на перевірці конфігурації до першого запису. `configure` з таким коренем доданого проєкту може дійти щонайбільше до `lstat` каталогу всередині репозиторію ([safe-repository-access](../src/config/safe-repository-access.ts) відхиляє вихід за корінь, керівні символи і `.git`), без читання вмісту та запису. Переміщення коренів мають власну строгу перевірку в [consumer-project-relocation](../bin/consumer-project-relocation.ts).
- Знімок: `isScopedSourceSnapshot` у [run.ts](../bin/run.ts) перевіряє лише форму експорту `--recovery-review`. `begin` і `complete` вимагають збігу всього запиту зі свіжо обчисленим, `inspect` — із digest збереженої резервації; шляхи для читання беруться з журналу, не із запиту. Підроблений digest відхиляється в усіх трьох режимах.

#### Мертві експорти та схеми без завантажувача

**P1 · S.** `vex impact` дає `safe` для дев’яти експортів без жодного споживача, близько 310 рядків: `recordInstructionActivationUse`, `readDecisionRecord`, `readResearchSynthesis`, `readResearchResult`, `inspectDecisionRecords`, `inspectResearchSyntheses`, `inspectResearchRecords` у [research-decision](../src/research-decision.ts) і `checkpointAndCloseWorkspaceDatabase`, `assertFreshWorkspaceDatabaseSchema` у [project-upgrade-storage](../src/config/project-upgrade-storage.ts). Knip їх не показує; причину встановити через `knip --trace-export`. `lint:knip` окремо падає на `coveragePhaseProducerObservation` і `ObservedTestEvidenceClassification`, які використовуються лише у своїх файлах. Схеми `final-assurance-packet`, `final-assurance-review`, `final-assurance-reverse`, `final-assurance-state`, `runtime-config-repair-inspection` і `workflow-attempt-recovery-decision` не завантажує жоден файл `src`, `bin`, `tooling` чи `tests`.

1. Видалити дев’ять функцій і допоміжний код, який використовували лише вони. Прибрати `export` із двох знахідок knip.
2. Для кожної схеми вирішити: підключити до перевірки або видалити з `schemas/`, `files` пакета й інвентарних тестів. Готово, коли `lint:knip` проходить із `--max-issues 0`, а `vex impact` не показує посилань на вилучене.

#### Repair-інструменти — власник і умова вилучення

**P2 · M · вхід Execution Catalog Task 9.** Тимчасові інструменти мігрують наявні артефакти, але ні для одного не записано власника, beforeimage й умову вилучення, яких вимагає правило final-state. Разом близько 7,5 тис. рядків: [repair-release-retarget](../bin/repair-release-retarget.ts), [repair-native-delivery-evidence](../bin/repair-native-delivery-evidence.ts), [historical-terminal-synthesis-capture](../bin/historical-terminal-synthesis-capture.ts), [repair-research-records](../bin/repair-research-records.ts), [historical-normalization-resume](../bin/historical-normalization-resume.ts), [repair-delivered-work-continuation](../bin/repair-delivered-work-continuation.ts) з [delivered-work-continuation-repair](../src/orchestration/delivered-work-continuation-repair.ts), [repair-work-state](../bin/repair-work-state.ts), [read-only-dispatch-repair](../bin/read-only-dispatch-repair.ts) зі [спільним кодом](../src/orchestration/read-only-dispatch-repair.ts), [reconcile-readonly-dispatch](../bin/reconcile-readonly-dispatch.ts) і [synthesis-observation-correction](../bin/synthesis-observation-correction.ts). Rebind-команди мають розділи специфікації й до переліку не входять.

1. Для кожного інструмента записати власника, cohort артефактів, beforeimage, умову й дату вилучення. Інструмент без активного cohort видалити в межах Task 9.
2. Спільне читання й запис заморожених планів (п’ять ручних писачів `O_EXCL` замість `SafeRepositoryAccess.writeExclusive`) робити лише для інструментів, що лишаються, після перевірки еквівалентності fsync і режиму 0600.

#### Runtime-код і конфігурація — один доказ на операцію

**P1 · M.** Кожна перевірка поточності runtime-коду заново будує перелік шляхів і знімок 271 файла пакета. На Windows вимір аудиту 2026-12-13 дав ~33 мс для `runtimePackageCodePaths` і медіану ~192 мс для `snapshotRuntimePackageSources`. Виклики є в `local-work-admission`, `admitted-session-execution` (через `assertAdmittedRuntimeCodeCurrent`, сім викликів у `run.ts`), `terminal-assurance-evidence`, `host-state.ts` і `runtime-code-rebind`, тож один `run` платить двічі-тричі. `terminal-assurance-evidence` уже повторно використовує `parent?.codePaths`. `loadRuntimeConfig` має понад сто викликів і щоразу перечитує байти конфігурації через перевірений читач.

1. Будувати `{paths, digest}` один раз на межі операції та передавати до допуску, перевірки, assurance і rebind. Так само передавати вже завантажену конфігурацію. Кеш на рівні процесу не вводити без рішення власника специфікації.
2. Лічильник у тесті: один `run` викликає `snapshotRuntimePackageSources` не більше одного разу. Digest і відмови не змінюються, тести підміни байта й відсутнього файла падають як раніше.

#### Схеми — лінивий спільний реєстр валідаторів

**P1 · S.** Близько 12 схем компілюються під час імпорту модулів, які `run.ts` завантажує для кожної команди через `workspace-database-cli.ts` і `transition-proof.ts` (вимір аудиту 2026-12-13: ~0,2 с на старт CLI, зокрема для read-only команд). `documentation-change-event.v1` компілюється тричі (`policy-transition.ts`, `clear.ts`, `research-decision.ts`), `implementation-scope.v1` — двічі. У `src` 27 екземплярів `Ajv2020` у 20 файлах із п’ятьма наборами опцій.

1. Компілювати при першому використанні за зразком `work-state-schema.ts` і `envelopes.ts`: один валідатор на `$id` і набір опцій. Не-strict випадки (`envelopes`, `implementation-scope`, `transition-proof`) зберегти.
2. За [ajv-compile-observer](../tests/helpers/ajv-compile-observer.ts) імпорт `run.ts` не компілює жодної схеми, кожен `$id` компілюється не більше одного разу на процес, тексти помилок не змінюються.

#### Pre-commit — знімок індексу та паралельні етапи

**P2 · S/M.** [materializeSnapshot](../tooling/staged-git-snapshot.ts) створює батьківський каталог для кожного з ~5 500 файлів. На Windows вимір аудиту дав 5,2 с проти 3,7 с із кешем каталогів і 2,7 с із паралельним записом. Етапи [хука](../tooling/knip-precommit.ts) лише читають знімок, але йдуть послідовно; `git rev-parse --show-toplevel` викликається тричі.

1. Створювати кожен каталог один раз і записувати файли паралельно обмеженими пакетами. Корінь Git визначати один раз і передавати далі.
2. Read-only етапи запускати паралельно з детермінованим порядком звіту; перша відмова зупиняє решту й прибирає знімок. Байти й режими знімка та перевірка staged-байтів не змінюються, час зменшується щонайменше на 30%.

#### Host — CAS-ядро і канонічний JSON з digest

**P2 · M · після задачі Host ↔ Journal.** У [Host](../src/host-state.ts) 27 однакових за формою `UPDATE … WHERE revision=? AND digest=?` із перевіркою `changes === 1`; відрізняються таблиця, ключові колонки й повідомлення. Сім блоків конструктора однаково перевіряють верифікатори. Близько 35 пар `canonicalJson(x)` і `canonicalJsonDigest(x)` серіалізують те саме значення двічі.

1. Додати приватні `casUpdate` і `trustedVerifier` у `host-state.ts` та `canonicalJsonWithDigest` у [canonical-json-core](../src/contracts/canonical-json-core.ts). Транзакція й повторна звірка лишаються в Host.
2. Перед перенесенням закріпити SQL і тексти помилок кожного сайту тестом. `bun/host-state.test.ts` підтверджує ті самі байти, digest, відмови й кількість SQL. Очікуване скорочення — близько 300 рядків.

#### CLI — спільний розбір аргументів і точка входу

**P2 · M · після рішень щодо [repair-інструментів](#repair-інструменти--власник-і-умова-вилучення).** Десять reconcile- і repair-команд мають власний цикл пар `--key value`, перевірки `--kind`, режиму, абсолютного кореня й ID; `requiredOption` повторено сім разів із п’ятьма формулюваннями. [reconcile-cli-contracts](../bin/reconcile-cli-contracts.ts) уже обслуговує три з них. Точка входу має два стилі main-guard, ручний повторний запуск у Bun у п’яти командах і щонайменше шість форм `{status: 'blocked'}`.

1. Додати `parseReconcileArgs` у `reconcile-cli-contracts.ts` з callback для повідомлень команди. Команди з іншою граматикою (`documentation-clear`, `configure`, `clean-init`, `historical-*`) не переводити.
2. Спільний вхід CLI (довідка, повторний запуск у Bun, відображення помилки в код виходу) вводити лише після контрактних тестів чинних JSON-відповідей, бо вони публічні. Очікуване скорочення — близько 400 рядків.

#### Tooling — спільний запуск процесів і подвійні реалізації

**P2 · M.** Близько 15 обгорток `spawnSync` для git і процесів у `tooling` та `tooling/agent` відрізняються лише таймаутом, кодуванням і повідомленням. Подвійні реалізації: `verifyForwardReviewSet` у [bin](../bin/forward-review-proof.ts) і [контролері](../../../tooling/agent/controllers/forward-review-proof.ts) з диференційним `tests/agent/forward-review-shared.test.ts`, читання файлів у трьох forward-контролерах, `committedResourcePaths` і `standaloneResourcePaths`, `identities` у `build-package.ts`.

1. Додати `tooling/process.ts` з `runSync` і `git`; `bin` зберігає власний захищений `committedGit`. Повідомлення з `UNKNOWN` передавати параметром.
2. Контролер реекспортує перевірку з `bin`, диференційний тест замінює один тест на тих самих фікстурах. Очікуване скорочення — близько 300 рядків.

#### Observed і preflight — спільні ядра

**P2 · M.** [observed-research-result](../src/orchestration/observed-research-result.ts) і [observed-synthesis-result](../src/orchestration/observed-synthesis-result.ts) мають близько 175 спільних рядків, зокрема `parsedObject`, `parseAccepted` і пролог побудови. [source-preflight](../src/orchestration/source-preflight.ts) і [source-preflight-operations](../src/orchestration/source-preflight-operations.ts) двічі перевіряють набір підготовок, включно з `preparationConfigMatches`.

1. Винести спільне ядро observed-результату з префіксом повідомлення як параметром; тексти помилок закріплено тестами.
2. Одна `verifyPreparationSet` у `source-preflight.ts`; зміну пройти через security review, бо це гейт. Очікуване скорочення — 200–290 рядків.

#### CLI run.ts — чисті перевірки в src і декомпозиція run()

**P3 · L · після примітивів перевірок.** `run()` у [run.ts](../bin/run.ts) — одна функція приблизно на 4 600 рядків (від рядка 7960). У файлі 179 чистих guard-функцій (~2 тис. рядків), у `runtime-config-rebind.ts` — ще 83. Таблиця меж вимагає, щоб чисті перевірки працювали без запуску команди.

1. Переносити чисті перевірки до `src/contracts` родинами разом із [єдиними примітивами](#контракти--єдині-примітиви-перевірок); слабші guards не посилювати неявно.
2. Розкласти `run()` за командами без зміни аргументів, кодів виходу й повідомлень; `run-entrypoint.test.ts` і `terminal-owner-release.test.ts` проходять без зміни очікувань.

#### Тести — спільний scaffolding і незалежні оракули

**P2 · L.** Оцінка скорочення без втрати діагностики — 3,5–4,8 тис. рядків, впевненість низька або середня. 91 файл вручну зберігає корінь фікстури при відмові: 494 прапорці, 215 умовних видалень, Windows-retry скопійовано в 9 файлах. 30 копій `isUnknownFunction`, 15 копій читання властивостей і 54 локальні `sha256`. 131 `expect` будує очікуване значення продуктовими `canonicalJsonDigest`, `canonicalJson` або `runtimeConfigDigest`; `source-preflight.test.ts` копіює продуктовий список рівнів ризику.

1. Додати `withRetainedRoot`/`withTempRoot` у `tests/helpers` і розширити `untrusted-call.ts`, переводити споживачів пакетами. Кластери `project-configuration-rebind-binding.test.ts:288–479`, `bun/service-operation-handoff.test.ts:1222–1663` і `runtime-config-rebind-fixture-lifecycle.test.ts:527–1317` зробити табличними з назвою й діагностикою кожного випадку.
2. Очікувані digest будувати незалежно через `node:crypto` над еталоном, складеним у тесті. Кількість виконаних сценаріїв не зменшується, кожна відмова зберігає своє повідомлення.

#### Тести — файли без явного запуску

**P1 · S · перевірка фактичного запуску.** Почати з двох файлів, названих у межах роботи Agent. Звірити також [кореневі тести](../../../tests/agent). Відсутність прямої згадки у скрипті не доводить пропуску, а `selected-static-tests-only` не підтверджує повну матрицю.

1. Простежити відбір у `tooling/agent/run-coverage.ts` → `run-bun-coverage.ts` і отримати фактичний список виконаних файлів зі звіту з назвами тестів.
2. Готово, коли кожен файл має названий запуск, а навмисна відмова одного тесту в ньому зупиняє відповідну перевірку. Застарілі файли видаляти окремо.

Статус 2026-12-22: `configured-context.test.ts` і `recover-issued-source-report-cli.test.ts` — EXECUTED (walk-відбір coverage плюс явні списки `test:pinned`/`test:repair:pinned` і windows-push-profile); кореневі `tests/agent` (11 файлів) виконавця не мають — прогалина відкрита до рішення про executor. Named-run intentional-failure proof виконано в ізольованому worktree (probe → exit 1 із названим fail, чистий прогін → exit 0). Базовий прогін кореневих тестів `bun test --timeout 5000 tests/agent`: 71 тест, 53 pass / 18 fail / 3 errors — причини: Windows-шляхи в `check-documentation`, відсутні історичні фікстури `.tmp`/`.agent/work` (`forward-policy-transition-integration`, `forward-project-config-integration`, `runtime-rebind-stale-report`), `EPERM` symlink, bash/PATH у `cloud-bootstrap`, неповний fixture-copy у `git-quality-hooks`. Виправлено 2026-12-22 у `0aa13ab55`: `check-documentation.test.ts` — 3 pass; `cloud-bootstrap.test.ts` — 5 pass (Git Bash, POSIX PATH, Windows timeout). Лишаються відкритими: `forward-documentation-clear` (потребує `VIDA_FORWARD_CLEAR_FIXTURE` і відсутні історичні `.tmp`-фікстури), три файли з відсутніми історичними фікстурами, `EPERM` symlink-кейс і `git-quality-hooks` (неповний fixture-граф; Windows pre-push гілка не збігається з очікуваннями Linux release-assurance). Вилучення застарілих файлів/кейсів потребує окремого підтвердження власника; скрипт-гейт не додавати до виправлення/вилучення застарілих файлів. Тріаж: `.agent/work/test-selection-audit-20261222/ROOT-TESTS-TRIAGE.md`; план виправлень: `.agent/work/test-selection-audit-20261222/R2-ROOT-REPAIR.md`. Запис: `.agent/work/test-selection-audit-20261222/VERIFICATION.md`.

#### Документи — застарілі статуси та якорі

**P2 · S.** Для [дослідження каталогу](research/configuration/execution-catalog-and-teams.md)
потрібні доступні першоджерела двох відсутніх робочих записів. До відновлення
їхній статус непідтверджений. Мітки A1b, B0, B2 і Checkpoint A визначає
[порядок циклу](../../../.agent/work/agent-flow-reactualize/S1-order.md).

### Powers

#### vp-mode — поточний кандидат і retrieval

**P2 · робоче дерево має поточний кандидат.** Для додаткових замірів діють точні profile, catalog і input bindings. [Поточний retrieval контекст](../../powers/docs/next-actions.md#owner-requested-retrieval-workflow-refinement) · [Процедура vp-mode](../../powers/skills/vp-mode/SKILL.md)

1. Звірити чинні зміни CLI/library/skill з acceptance і відокремити їх від кандидата AC-44.
2. На точних байтах перевірити strict search, exact selectors, профіль, exclusions, composition та receipt checker.
3. Для cross-group substitution спочатку зафіксувати погоджену семантику. Окремо перевірити checker/profile integration на реальному зв’язаному вході.
4. Після focused tests зафіксувати package-wide результат. Залишити matched comparison у його власній задачі D16.

#### H1 — пакет доказів і sign-off AC-47 та AC-57

**P1 · дозволена підготовка, рішення власника відкрито.** AC-59 прийнято окремо. Значення 421 file entries, 56 split/749 IDs, 365 rejected і 0 pending selection належать зафіксованому аудиту pin. [Step H](../../powers/docs/task-plan-step-h.md) · [AC-47 і AC-57](../../powers/docs/acceptance.md)

1. Звірити актуальний Wondelai pin, map і призначений exact packet.
2. Зібрати per-source line SHA/locator, attribution, spec/packet і D18 три протоколи та aggregation для SR-81/89/90/100.
3. Назвати кожен недостатній доказ і подати пакет власнику.
4. Записати exact sign-off або конкретний GAP в acceptance ledger.

#### AC-50 — bounded D57/H2 sign-off

**P2 · рішення власника.** H2 має окремі AC-82/83 acceptance. [AC-50](../../powers/docs/acceptance.md) · [Step H](../../powers/docs/task-plan-step-h.md)

1. Звірити H2-D receipt, D57 review і точні cell-level bindings.
2. Виділити claim AC-50, який реально підтримує цей scope, та явно подати залишкові GAP.
3. Зафіксувати рішення власника щодо цього exact subset.

#### UUPM — шість unmapped CSV і support JSON

**P2 · read-only inventory, admission за рішенням власника.** `charts.csv` 25, `google-fonts.csv` 1934, `landing.csv` 34, `motion.csv` 17, `products.csv` 192, `ui-reasoning.csv` 192. Разом 2394 data rows і чотири companion JSON за зафіксованим pin. [Інвентар і рішення H](../../powers/docs/next-actions.md#owner-gated-scope--step-h-content-extension)

1. Звірити donor pin, SHA кожного джерела, map і розділити normative rows та support files.
2. Для кожної сім’ї підготувати fit, attribution, точну кількість і причини виключень.
3. Подати per-family варіанти власникові. Для схваленого subset пройти packet, review, apply і readback.
4. Зберегти причини rejection/defer та точні receipts у map.

#### Powers delivery — host qualification і D-S8-3

**P2 · потрібні рішення власника й фактичні native receipts.** Шість D-S8-1 target outputs сформовано. D-S8-4 лишається відкладеним за окремим рішенням. [Delivery/E5](../../powers/docs/next-actions.md#delivery-target-status-e5ae5b) · [AC-27 і AC-28](../../powers/docs/acceptance.md)

1. Звірити outputs з manifest profile. Відмітити наявні capability receipts і відсутні проби для AC-27.
2. Звірити наявне Node evidence AC-28 з дозволеним способом перевірки. Записати точний залишковий GAP.
3. Отримати значення публічних metadata, channel decision D-S8-3 і scope host qualification.
4. Після цього перевірити install/run обраного артефакта та attributable Runtime evidence. Native Codex, OpenCode й Pi розглядати в погодженому host scope.

#### poteto-plugins — рішення щодо donor pin

**P2 · окреме рішення власника.** [Donor scope](../../powers/docs/next-actions.md)

1. Звірити джерело, attribution, придатність та кандидат revision.
2. Подати варіанти pin/admit/reject з конкретним дозволеним обсягом.
3. Зафіксувати рішення. Для схваленого джерела пройти чинну процедуру corpus admission.

#### D19 / AC-81 — live offer, dispatch і authority

**P2 · one-off H1 gate на local `main` у `d2848186`.** Живий ingress, authenticated dispatch, notification і чинне джерело revocation залишаються відкритими. [AC-81](../../powers/docs/acceptance.md) · [D19](../../powers/docs/decisions/D19-algorithm-delegation-for-human-loops.md)

1. Знайти й погодити host-owned entry point для offer і attributable human answer.
2. Зафіксувати exact decision/scope/source SHA/limits та refusal без відповіді перед dispatch.
3. Додати authenticated execution, per-decision evidence і notification через визначених owners.
4. Окремо погодити standing-preference authority та revocation. Перевірити stale answer, wrong scope і evidence drift.
5. Прив’язати реальний результат до AC-81.

#### F / AC-22 — findings і семантичні дублікати

**P2 · частково.** Scratch evidence підтверджує два спостереження, explicit merge, exact replay і відмову conflicting ID. [AC-22](../../powers/docs/acceptance.md) · [Findings contract](../../powers/skills/vp-mode/references/findings.md)

1. Закріпити реальні observation/merge receipts з первинними посиланнями.
2. Підготувати positive і negative semantic candidates. Перевірити equivalence та explicit confirmation.
3. Узгодити canonical store і перевірити replay, append-only custody та Runtime scope.

#### AC-34 — ризик змін інструкцій

**P2 · declared-risk audit готовий, recompute/provenance відкриті.** [AC-34](../../powers/docs/acceptance.md)

1. Зафіксувати bounded before/after inputs і допустимі risk/acceptance bindings.
2. Відтворити digest з фактичних bytes та підтвердити джерело класифікації.
3. Перевірити stale digest, semantic change під тим самим ID і належну вимогу нової acceptance.

#### AC-44 — канонічні рівні finding severity

**P2 · bounded candidate пройшов 158 focused tests.** Пакетний Windows результат має три таймаути, відтворені на базі. Локальні докази у `.agent/work/vida-open-queue-20261125/WORK.md`. [AC-44](../../powers/docs/acceptance.md)

1. Звірити точні bytes скоригованої таблиці severity та scoped review.
2. Перевірити donor-backed критерії, fences, інші шкали й inherited property labels у негативних controls.
3. Визначити інші донорські формати й перевірити кожен погоджений додатковий випадок.
4. Прив’язати package result та залишок форм і fidelity до AC-44.

#### Donor source updates — read-only triage

**P3 · за потреби при зміні revisions.** [Поточний порядок донорів](../../powers/docs/next-actions.md)

1. Зафіксувати перелік чинних donor pins і доступність джерел.
2. Виконати `check-source-updates` / `triage-donor-updates` та перевірити derived статус кожного джерела.
3. Адресувати підтверджений drift власникові pin із доказом та окремим proposed scope.

#### D16 — порівняння frozen 40-ID trial

**P3 · умовно перед новим matched-comparison claim.** [D16 і retrieval evidence](../../powers/docs/next-actions.md#d16-instruction-organization)

1. Зберегти v1.1 trial та зафіксувати новий v1.2 input, profile і exact ID selection.
2. Провести matched baseline і treatment на рівнозначних входах.
3. Опублікувати порівняння тільки після звірки artifact bindings і фактичних показників.

#### D59 — можливе розширення на 468 CSV atoms

**P3 · окреме рішення власника.** [D59](../../powers/docs/decisions/D59-lossless-instruction-modules.md)

1. Звірити чинний D59 scope і перелічити exact CSV candidates та їхні locators.
2. Підготувати lossless перевірки, bounded batching, rollback і proof без пропусків.
3. Після окремого підтвердження виконати лише погоджений batch і звірити before/after payloads.

#### CAT-D6 і setup policy choices

**P3 · умовні рішення власника.** [Deferred decisions](../../powers/docs/traceability.md)

1. Звірити ledger CAT-D1/D2/D5/D6/D7 з чинним профілем і залишити в черзі фактичні відкриті вибори.
2. Визначити scope CAT-D6 та outstanding setup approval/context рішення за їхніми SR/AC.
3. Записати attributable рішення у відповідних документах. Mutation evidence прив’язати до окремо дозволених inputs.

### Plugin

Окремої черги або підтвердженого standalone delivery item для `packages/codex` немає. Codex identity перевіряється в Runtime Task 4. Підтримувані host targets входять до Powers delivery, а live CLI/package closure — до відповідного Agent завдання. Спільний workspace і склад релізу охоплюють Agent та Codex. У `packages/codex` є тільки маніфест пакета. Powers формує власні маніфести Codex окремо. Зберегти незалежну поставку обох продуктів. [Workspace](../../../package.json) · [Codex manifest](../../codex/package.json) · [Agent release roots](../bin/local-release-artifacts.ts) · [Powers manifest builder](../../powers/scripts/build-manifests.ts) · [Powers payload test](../../powers/tests/plugin-payload.test.ts)


### Queue reconciliation

Один запис на результат. Runtime Task 6 і Catalog Task 6 мають різні AC.
AC-37/39 та `.vida` належать Agent. Статуси Powers належать його реєстру.
D-S8-4 відкладено рішенням власника.

## Current delivery cycle

Чинний обсяг визначає [активна черга](#active-task-list).

## Execution catalog architecture

[Рішення](decisions/configuration/execution-catalog-and-teams.md) · [План і залежності](plans/execution-catalog-and-teams.md)

## Current delivery state

**P0 · v0.1.37 із `cedf7bd9` поставлено й встановлено у Windows та WSL.** Операція-наступник `local-b5110dbb-91ba-4d69-9e24-a0dcb36347b7`; CI-прогін 48956717023, спроба 1, `success`; реліз має 9 активів. Хеші виконуваних файлів (Linux `73da62dd63ef6922d24a8a072ef72b52d7ccf37cb0696758697431a41d2d8e6e`, Windows `a531ab94eda368e504a5bb9f42218e16df46a145edefa1a799c14776caca1e14`) збігаються зі SHA256SUMS і дайджестами GitHub. Приймання власником виключено в dev-режимі (QC-12, 2026-12-11); формальне Runtime acceptance не заявляється.

## Real repository adoption boundary

Технічна ініціалізація завершена. Власники даних, старих ідентифікаторів і БД
збережені. Квитанції належать `.agent/work/runtime-terminal-owner-disposal-20261109-r1/`.
Стан машини не є частиною документації.

## Completed dependencies and merged queue entries

Реалізовані залежності й попередні спроби зберігає Git. Поставка не закриває
призупинені спроби. Окрема кваліфікація інсталятора не поширюється на весь продукт.

## Remaining work outside the implementation plan

### Qualify installation recovery and offline resource discovery

Для кожного заявленого шляху відновлення й автономного пошуку ресурсів є
нативний доказ. Відкрита перевірка незміненого інсталятора в ізольованому
обліковому записі Windows із реальним PATH користувача.

### Close whole-product development-quality debt

Coverage, frozen CRAP і мутації прив’язані до поточної ревізії. Відкриті
Windows EPERM для файлових симлінків, фізичні перегони, нативні відмови
та закриття ресурсів, таймаути й SDK-lock. Збільшення паралельності
потребує підтвердженої ізоляції виконавців.

## Evidence custody

Historical records, FAIL/UNKNOWN, backups, operation journals and native fixture
roots retain their original bindings and recovery owners. Removing a duplicate
or obsolete queue entry changes documentation only. It does not settle,
supersede, delete or authorize replay of a persisted runtime operation.
Attributable user testing remains required for Runtime acceptance.
