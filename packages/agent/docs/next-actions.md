# Runtime next actions

Owner: repository maintainers. Updated: 2026-12-26.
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

#### Поточний цикл

На [встановленій версії](#current-delivery-state) виконати A2b.2 та окрему A3b.
Перед активацією A4-L2 усунути [блокери сховища](#блокери-активації-a4-l2),
перевірити архівних читачів і підготувати резервну копію. Дозвіл власника отримано.
Для призупиненої роботи із запитом лише на читання без відповіді діє виняток
[специфікації](system-specification.md).

#### Черга виконання Agent

**Перший результат** — підтвердити на встановленій версії корекцію після
відомого збою writer (A2b.2 Runtime). Відсутність квитанцій prewriter не
визначає наслідків роботи writer. UNKNOWN лишається для інспекції без повтору.
A2b.1 Source пройдено на `95d34a20c` (224 pass і 382 pass + 1 skip, докази в
`.agent/work/a2b1-source-verification-20261222/WORK.md`); після цієї ревізії
Source змінювався, тому повна перевірка потрібна на поставлюваній ревізії.

| Задача            | Стан і передумова                                                                                                                                      | Доказ закриття                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A2b.2 · Runtime | v0.1.42 встановлено. Потрібен підтверджений термінальний збій writer з відомими наслідками на ізольованій роботі | На одному встановленому пакеті підтверджено наслідки збою, захоплення стану і корекцію зі свіжим дозволом. Версія, виклик і результат зв’язані |
| A3b.1 · prewriter | Потрібна ізольована спроба з відомим збоєм читання до запуску writer, простроченим lease та збереженим станом Mastra | Підтверджено право відновлення через `--recover-failed-prewriter-owner`                                                                        |
| A3b.2 · prewriter | A3b.1, той самий запуск                                                                                                                                | Квитанція `--transition-failed-prewriter` узгоджена з першою операцією і станом після переходу                                                 |

A3b ведеться окремо до Checkpoint A. Перевірки на встановленій версії
виконуються послідовно. Докази Source не замінюють приймання Runtime.

| Порядок                      | Що розблоковує наступний крок                                                                                                                                                                                                                                                                                                                                                                                                    | Що можна готувати паралельно                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 1. A2b · відомий збій writer | Для PLAN або EXECUTE доведено наслідок. Одна корекція в тій самій фазі потребує свіжого дозволу. Відмова зберігає стан                                                                                                                                                                                                                                                                                                           | Звірка [відбору тестів](#тести--файли-без-явного-запуску) та підготовка входів                |
| 2. A4 → B0 · окремі цикли    | A4-L · **читач і явний запис rollover готові на Source, активація відкрита**: `commitLedgerRollover` записує архів і локатори паузи однією транзакцією, resume та repair їх читають (`tests/bun/paused-resume-archive.test.ts`, `tests/bun/paused-replacement-rollover.test.ts`). A4-I має Source-доказ відновлення init за чинним наміром, кваліфікація Runtime чекає поставки. B1 повторно відкривається лише за втрати доказу | Аналіз [часу підготовки Windows](#windows--час-підготовки-stopped-source) за готовими звітами |
| 3. Checkpoint A → B2         | Профілі, звичайна задача, числова кваліфікація та незалежна звірка recovery прив’язані до однієї встановленої версії. До завершення B2 Source заморожено                                                                                                                                                                                                                                                                         | Перевірка квитанцій і проєктування наступних змін без запису в Source                         |

[Відновлення після паузи](../src/orchestration/resume-paused-local-work.ts) і preflight
read-only repair беруть release з архіву лише за локатором `paused_release` цієї паузи.
CAS та перевірка конкурентів залишаються на активному Ledger.
[Контракт](system-specification.md) описує явний `commitLedgerRollover` і його відмови.
На Source перевірено відновлення pending після переривання процесу зі збереженим
токеном. Повтор з тими самими даними не створює другого архіву. Доказ у
`.agent/work/ledger-rollover-recovery-20261226/WORK.md`.
Перед завершенням транзакції Host звіряє наступний Ledger, квитанцію і кожен
локатор паузи. Під час підготовки й публікації Host заново звіряє ID квитка,
claim та release зі збереженим архівом. Кожна фаза читає спільний архів один
раз і будує індекс для всіх його пауз. Перелік таблиць для зв’язування пауз
Host читає раз на фазу. На 100 роботах без оренди кількість цих запитів
за дві фази скоротилася з 400 до 2. На одній паузі кількість адресних
читань стану зменшилася з 7 до 3. У локальному порівнянні на Windows
(30 вимірів на версію) медіана повного `commitLedgerRollover` для однієї
паузи знизилася з 19,10 до 16,21 мс, а для 100 робіт без пауз зросла
з 84,83 до 86,50 мс.

Host перевіряє записи governance за один прохід і звіряє покоління
кожного сховища один раз за прохід. Для 24 завершених операцій у двох
сховищах кількість запитів до записів зменшилася з 27 до 3, до поколінь
із 24 до 2. В окремому порівнянні на 100 роботах зі 100 завершеними
операціями медіана знизилася зі 162,05 до 152,49 мс (30 вимірів на версію).
Квитанції та перевірені рядки БД збіглися в усіх трьох сценаріях.

На активному Ledger повтор capture і writer
correction звіряють квиток, усі claims та операцію release однією перевіркою.
Після rollover окремий локатор `stopped_release` пов’язує writer correction
з архівом. Повтор capture перевіряє всі проміжні сегменти, включно з уже
звільненими правами. На Source перевірено F1 від зупинки через два rollover
до повторної видачі прав, виправлення файлу й успішної валідації.
На ізольованій БД перевірено два послідовні rollover і відновлення з першого
архіву. Наступне покоління потребує оригінальної квитанції з токеном попереднього
rollover. Звичайне обслуговування та звільнення без завершеної архівації
не дають цього права. На копії БД config rebind зберігає UNKNOWN після
архівації через окремий локатор `readonly_bookkeeping`. Підміна його типу
блокує план і повторне отримання прав. Неоднозначні release, непідтримані
capture та pending research без підтвердженого звільнення блокують rollover.
Попередні передачі прав writer і скасування черги перевіряються за зв’язками
квитків та ревізіями. На копії сховища серед 37 призупинених робіт без
наступника підтверджено 30 звичайних ланцюжків квитків, 6 звільнень
`terminal-owner` за оригінальними байтами apply та 1 квитанцію `stopped-source`.
Для 9 із 30 пауз із різними digest Source у Work і Journal на копії звірено
початкові знімки, зміни writer і передачу прав. Локатор `writer_postimage`
перевірено на двох послідовних rollover тестової БД. Точний повтор
`session-release` зі штатним результатом writer після кожного rollover
повертає поточний стан без запису. Старий подвійний маркер прострочення
придатний лише для архівації. Для `terminal_owner` перевірено повтор після двох
rollover на тестовій БД без видачі прав.

##### Блокери активації A4-L2

На копії від 2026-12-26 виявлено три окремі перешкоди.

1. Квитанція ініціалізації та Ledger належать тому самому workspace.
   Його ідентифікатор відповідає попередньому фізичному кореню.
   Поточний корінь дає інше значення. Потрібне відновлення вихідного
   workspace або окремо погоджена міграція. `--move-project` призначено
   для переміщення проєкту в межах тому й не переприв’язує Host.
2. Попереднє блокування обслуговування покоління 4 звільнене без архівної
   квитанції rollover. Потрібна процедура переходу від такого блокування
   до першої архівації зі збереженням доказів. Сам токен цього не вирішує.
3. В однієї роботи PLAN залишився активний квиток. Штатне завершення
   або звільнення потребує перевірки власника в належному workspace.

Після усунення блокерів перевірити повний rollover на свіжій копії.
Перевірки окремих пауз не доводять готовності всього сховища.
Схему на робочому сховищі не встановлено й не активовано.
Для автоматичного
rollover за порогом спочатку визначається резерв для завершення вже допущених
робіт і безпечний перехід під maintenance fence.

##### Порядок виконання незалежних робіт

У поточному пілоті працює один виконавець над однією підзадачею. Паралельні колонки описують
незалежність робіт. Спільні файли, збірку, індекс і важкі перевірки використовувати
послідовно. Кожна поставка має власний цикл. [Порядок і тригери](../../../.agent/work/agent-flow-reactualize/S1-order.md)

| Незалежний напрям після B2                                | Залежності й результат                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI та Host                                               | [Примітиви перевірок](#контракти--єдині-примітиви-перевірок). Зміни спільних CLI-файлів послідовні                                                                                                                                                                                     |
| Runtime 3–5                                               | Окремо кваліфікувати clean-init, config/context і CLI parity. Вилучення V1 чекає рішення власника. Шлях SKILL.md належить Task 4. Розрив plan/resume чекає контракту config                                                                                                            |
| Якість і борг                                             | Відбір тестів → зв’язок сценарію з функцією → незалежна звірка результату. Для [типів](#pre-commit--типи-аргументів-результатів-і-записів) брати одне джерело даних та його споживачів. Windows і [аудит Host](research/testing/refactoring-baseline.md) можуть готувати окремі докази |
| [Execution Catalog](plans/execution-catalog-and-teams.md) | Після рішення про старт і Task 0 → кваліфікація та поставка 1 → 2 → 3 → 4. Для 5 потрібні контракт ролей і чинна lease. Контракти 5 відкривають 6. Після 6 окремо готувати докази 7 і 8, для 8 потрібна також 2                                                                        |
| Завершення Catalog                                        | 4–8, T2b-wholesale, інвентар repair і terminal/no_pending для всієї групи → 9 → незалежна кваліфікація 10. Етап E має власний тригер QC-11                                                                                                                                             |

[Powers](#powers) веде власну чергу. [Plugin](#plugin) не має окремої поставки в цьому плані.

**Межі роботи.** Під час поточного циклу відкриті лише причинні блокери й
підготовка доказів. Між Checkpoint A та B2 Source незмінний. Планові зміни
Agent належать періоду після B2. Збіги з T1–T8 мають одну реалізацію.
Перший незалежний кандидат — [примітиви перевірок](#контракти--єдині-примітиви-перевірок).
Код, що підлягає видаленню, не потребує дедуплікації. Зміни формату,
повноважень і допустимих входів мають окреме обґрунтування у специфікації.
S — локальна зміна, M — кілька споживачів, L — кілька перевірних результатів.
Шляхи Agent відносні до `packages/agent`. [Доказ фактичного виконання тестів](#тести--файли-без-явного-запуску) прив’язано до ревізії прогону.

#### Runtime Task 6 — профілі, поставка і звичайна задача

**P0 · перевірка встановленої v0.1.42.** Докази профілів і звичайної задачі стосуються однієї поставленої версії.
Окремі відкриті докази — операції того самого запуску `--recover-failed-prewriter-owner`
і `--transition-failed-prewriter`, числова кваліфікація та незалежне підтвердження
меж відновлення. Відсутність доступу споживача до activated unobserved recovery
залишається питанням специфікації поза P0. Технічна поставка не дає приймання.

**Generic-механізми.** Список із [generic-mechanisms.md R4](../../../.agent/work/agent-flow-reactualize/generic-mechanisms.md).
T1 і T2a завершено. A1b закрито 2026-12-22 без власного дизайну, тому умовні
включення T2b-narrow, T4a і T8 в A1b не спрацювали. Усе нижче — після B2:

- P2: T5a (ніколи між Checkpoint A і B2); T4-residual+T3, осі окремо (custody route / observation origin / receipt proof / correction disposition); T2b-wholesale до Catalog Task 9; T4a; T8.
- P3: T7 лише за відтвореного залишкового шляху stale-version; T6 разом із Catalog; T5b у Catalog Task 6 (design/fixtures), live у Task 9.

[Умови циклу](#черга-виконання-agent) визначають порядок. Уніфікація формату denial поза
обсягом. Capture-derivation уже має спільного власника `verifyWriterCaptureReceipt`.

Локальна кваліфікація пари Task 6 зберегла незапечатаний архів у стані `UNKNOWN`. Операція лишається для інспекції. Публічна поставка має власні квитанції у [стані поставки](#current-delivery-state). [Локальний стан](../../../.agent/work/task6-producer-timeout-r175/qualification-readback.json)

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

| Коли                  | Мінімальний обсяг                                                                                                                                                                 | Що блокує закриття                                                                                           |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Кожна підзадача       | Один AC → змінені функції й залежні споживачі → наявна або нова перевірка. Для змін лише в деклараціях типів без зміни виконуваного коду достатньо статичної перевірки за TESTING | Пропуск виконуваного коду, який потребує перевірки, порожній запуск або застарілий звіт                      |
| Скорочення тестів     | Для кожного вилученого випадку відома перевірка, яка виявляє той самий дефект. Для критичних змін потрібна дозволена цільова мутація або доведене еквівалентне виявлення          | Втрачено окремий сценарій відмови, CAS, persistence, authorization чи UNKNOWN. Відновити попередню перевірку |
| Кваліфікація функцій  | Зіставлені функція, ризик, покриття і чинний фіксований бюджет. За перевищення CRAP спочатку відокремити складне рішення від I/O або закрити конкретну неперевірену гілку         | Відсутня функція, невідповідний знаменник, перевищений бюджет або регресія відносно baseline                 |
| Кваліфікація продукту | Повна належна матриця на поточних входах та незалежна перевірка. Цільовий результат має окремий статус                                                                            | Частковий звіт видано за повний, втрачено платформу, кампанію чи походження даних                            |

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

| Межа                                                  | Умова готовності                                                                                               |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Бутстрап і декомпозиція                               | Один AC, власник і спостережувана регресія                                                                     |
| [Мінімізація тестів](../TESTING.md#test-minimization) | Парна зміна пройшла `quality:task`. Рев’ю підтвердило зв’язок із критерієм приймання й захист після скорочення |
| [Knip](../knip.config.ts)                             | Немає невикористаних входів, експортів і застарілих приглушень                                                 |
| [Oxlint](../oxlint.config.json)                       | Нуль діагностик без послаблення правил                                                                         |
| Типи, формат, AST                                     | Перевірені ті самі байти, включно з кореневим tooling                                                          |
| Чисті рішення                                         | Відсутні приховані ефекти через залежності                                                                     |
| Цільові тести                                         | Ненульове виконання потрібних сценаріїв на відповідній платформі                                               |
| Property, model, fuzz                                 | Незалежний критерій і відтворюваний контрприклад                                                               |
| Coverage і CRAP                                       | [Незмінні бюджети, перевірка походження та повноти](#coverage-і-crap--обовязкові-докази-без-дублювання-тестів) |
| Мутації                                               | За наявності дозволу підтверджено виявлення тих самих дефектів                                                 |
| Поставка                                              | Квитанції артефакту і встановлення відокремлені від приймання                                                  |

**Карта контурів**

[Реєстр](../tooling/mutation-partitions.ts) визначає склад і режим кожного контуру.
Умови нижче належать підзадачі, яка змінює відповідну поведінку.

| Група              | Очікуваний доказ                                                                 |
| ------------------ | -------------------------------------------------------------------------------- |
| Ядро і час         | Межі часу відтворювані, після відмови немає ефекту                               |
| Конфігурація       | Допустимі значення проходять, відсутній або неоднозначний профіль відхилено      |
| Зовнішні контракти | Round-trip збігається з незалежним еталоном, перевірені розмір і невалідний ввід |
| Повноваження       | Недозволена дія зупиняється до запису                                            |
| Host і сесії       | CAS захищає від конфлікту двох записів, журнал узгоджений після restart          |
| Життєвий цикл      | Застарілий fence, чужа прив’язка й зміна джерела блокують перехід                |
| CLI                | Маршрут, код виходу, потоки виводу й фактичний ефект відповідають контракту      |
| Ініціалізація      | Повтор після переривання до або після запису не дублює ефект                     |
| Відновлення        | Втрата ACK зберігає UNKNOWN і блокує повтор                                      |
| Докази             | Чужа, відсутня, неоднозначна або застаріла квитанція відхилена                   |
| Документація       | Застарілі посилання і відсутні обов’язкові файли виявлені                        |
| Оновлення          | Дані відновлюються з ізольованого образу                                         |
| Поставка           | Маніфест, артефакт та встановлена версія узгоджені                               |
| Файлова система    | Нативні докази для обох ОС охоплюють блокування, посилання та конфлікти          |
| Експорти           | Публічний API сумісний з типами споживачів                                       |

#### Agent–Powers runtime — AC-37, AC-39 і .vida

**P1 · чекає рішення власника: owner і точна scope (крок 1).** [Powers acceptance](../../powers/docs/acceptance.md) · [Runtime decision](decisions/work-items/runtime-first-development.md)

1. Визначити owner і точну scope для UI/human acceptance, похідного індексу та `.vida` cutover. Звірити залежності кожної зміни окремо.
2. Для AC-37 перевірити стан очікування відповіді користувача. Для AC-39 — відновлення з нормативних source та external references.
3. Для storage cutover підготувати inventory, backup і recovery через чинний owner до окремого дозволу. Записати виконані докази в їхніх AC.

#### Execution Catalog Task 1 — YAML і завершення кваліфікації

**P2 · контракти й скінченні obligations є на main; регресію `decision_equals` перенесено до Task 6.** Звірка 2026-12-25 на `f17886fdf`: випадки з кроків 1–3 [плану Task 1](plans/execution-catalog-and-teams.md#task-1--typed-final-contracts-and-finite-compiler-obligations) є в `tests/execution-catalog-{contract,compiler,compiler-gates}.test.ts`. Бракувало відмов high-risk графа без `independent_test`, `focused_correctness` чи `focused_requirements` та другого послідовного `develop` — їх додано. Цільові набори контракту, компілятора та `workflow-plan-contract`: 50 pass, 0 fail, ліміт 5 с. Структурна частина поставлена у v0.1.23. В ізольованому checkout зафіксовано 88/88 baseline тестів, 3 Killed, 4 Survived, 1 UNKNOWN і 645 не запущених мутантів. Коміту `f9bf852c` у цьому репозиторії немає (`git cat-file -e` повертає 128), тому кандидат звіряти за збереженими входами робочого запису. Локальні докази у `.agent/work/vida-open-queue-20261125/WORK.md`.

1. **Вирішено 2026-12-25:** `transitions` і predicates відкладено до Catalog Task 6, бо перехід змінює schema workflow. Регресія `decision_equals` належить кандидату з `transitions`, якого немає на main; schema і parser приймають `edges` та `required_after`.
2. Після вибору `transitions` долучити [збережену регресію](../../../.agent/work/vida-open-queue-20261125/catalog-task1-forward-ancestry/forward-ancestry-test.patch): producer з паралельної гілки відхиляється. Окремо оцінити мутанти діагностичних рядків проти контракту (серед збережених: Killed 276, Survived 210).
3. Перевірити точне покриття та frozen CRAP на нових байтах через допущеного producer. Не виконано.
4. Після окремого дозволу на точну нову ревізію перевірити mutation contour. Зафіксувати фактичний результат кожного мутанта.
5. Прийняти незалежні Code/Static докази і провести власний цикл інтеграції та доставки.

#### Execution Catalog Task 2 — merge, provenance та enablement

**P2 · чекає поставки Task 1 та рішення власника про старт Catalog (Task 0 не виконано).** Підготовлені випадки disabled update, provenance conflict і custom rebind. [План Task 2](plans/execution-catalog-and-teams.md#task-2--local-catalog-merge-provenance-and-enable-semantics)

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

**P2 · поставлено, кваліфікація часткова; сценарії Windows можна запускати.** [План Task 3](plans/runtime-project-model.md#task-3--clean-initarchiverepair-effect-owner) · [Нативні докази](#current-delivery-cycle)

1. Розкласти невиконані fault/recovery сценарії по наявних archive, retire і receipt owners.
2. Linux підтвердив відмову при зайнятому Host fence, точний CAS до захоплення fence та чотири сценарії C3. Повторне приймання Windows залежить від завершення в межах чинних 45 с і 180 с відповідно. Межу 180 с для fault-сценаріїв у Windows задає `CLEAN_INIT_FAULT_CASE_TIMEOUT_MS` з `36a823b1`; у Linux вона 120 с.
3. Закрити тільки доведений причинний GAP цільовими native перевірками й журналом. Зберегти старі FAIL/UNKNOWN.

#### Runtime Task 4 — залишкова кваліфікація config і context

**P2 · v1 активний, докази часткові.** Правило шляху `SKILL.md` виконано в `44e9a5c7e`. [План Task 4](plans/runtime-project-model.md#task-4--configcontext-adoption-and-codex-identity)

1. Зібрати точні докази прийнятого product mapping і збереження фізичного storage.
2. Відпрацювати ширші recovery та refusal випадки на bound fixture.
3. Звірити решту full-suite і numeric доказів з актуальними inputs та повернути невизначеності відповідному owner.

#### Runtime Task 5 — залишкова CLI/native parity

**P2 · поставлено, підтверджені Linux PTY і Windows ConPTY.** [План Task 5](plans/runtime-project-model.md#task-5--interactive-initconfighelp-and-package-parity)

1. Звірити матрицю інтерактивного й explicit init, cancel та repeat з native receipts v0.1.23.
2. Позначити невиконані сценарії help/argument handling, package parity і recovery.
3. Запустити лише потрібні перевірки на чинному артефакті та записати платформу, args і фактичний exit.
4. **Спільна перевірка версії · M · перенесення виконано** ([check-primitives](../src/contracts/check-primitives.ts)). Відкрите лише звуження допуску `LOOSE_VERSION`, яке потребує рішення власника специфікації. Вихідне спостереження: у [packageIdentityMatches](../bin/development-controller.ts) вираз допускає `01.2.3` та компонент поза межами safe integer. [parseReleaseVersion](../bin/local-release-artifacts.ts) і `stableVersionParts` у [rebind](../bin/runtime-config-rebind.ts) суворіші. Звірити [правила версій](system-specification.md#build-version-selection) і розділити випадки читання історії та допуску нового кандидата.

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
4. **Маніфест Windows · M · поставлено у v0.1.40.** `Test-NativeManifest` в [install-windows.ps1](../tooling/install-windows.ps1) один перевіряє форму `VidaStandaloneBuild/v1`, target, імʼя EXE і SHA-256 для `Get-LatestNativeRelease` та перед заміною файла. Версію релізу, розмір і версію після встановлення перевіряють ті самі виклики. [Фікстура](../tests/windows-latest-install.fixture.ps1) підміняє кожне поле й бачить відмову до заміни, а після відмови postcheck звіряє відновлені байти. `standalone-identity-target.test.ts` проганяє ті самі підміни через `verifyStandalone`. Фікстура підставляє профіль і PATH; незмінений скрипт у відокремленому профілі лишається в пункті 2. Розбіжність версії після успішного запуску нового EXE не відтворювалась.

#### Agent quality — whole-product докази

**P2 · кваліфікація на актуальних байтах відкрита.** [Відкриті сценарії](#close-whole-product-development-quality-debt) · [Правила доказів](../TESTING.md)

1. Звірити Source зі звітами coverage і frozen CRAP за [критеріями кваліфікації](#coverage-і-crap--обовязкові-докази-без-дублювання-тестів). Вказати змінені входи та які докази втратили чинність.
2. Відпрацювати Windows symlink/EPERM, фізичні filesystem races і native close/failure injection у scoped fixtures.
3. Підтвердити process closure і SDK lock custody зі своїми receipts.
4. Відтворити pre-push у linked worktree. Ізолювати Git-середовище fixture та перевірити збереження конфігурації основного репозиторію. Два запуски зафіксовано у `.agent/work/p0-task6-profile-rebind-20261126/push-and-merge.readback.json`.
5. Mutation запускати для окремо дозволеного contour і commit. Звірити числові результати й решту GAP.
6. **Збірка SDK у чистому дереві · M · B9 · відсутній компілятор досі не називається.** У Windows залежності можуть опинитися в корені workspace. [Формування SDK](../tooling/build-package.ts) прив’язує `node_modules` пакета до тимчасового знімка і запускає `typescript/bin/tsc` з нього. Перевірено обидва варіанти на одному патчі. Залежності в корені workspace залишили знімок без TSC. Залежності в пакеті дали успішну збірку, побайтовий збіг обох lock-файлів і 18/18 тестів контролера й очищення. Звірити розташування за [Windows CI](../../../.github/workflows/agent-native-delivery.yml), виявляти відсутній компілятор до випуску декларацій та називати відсутню передумову. Не підбирати інший TSC через PATH. Підтвердити збірку за власним lock пакета, рівність `dist/portable/bun.lock` і `bun.lock`, `sdk-formation-capture.test.ts` та `development-controller.test.ts` на свіжих виходах.
7. **Pre-commit у Windows.** Залежності workspace можуть посилатися за межі [знімка індексу](../tooling/staged-git-snapshot.ts). Так відтворено `ENOENT` для `@babel/parser`. Пакетне встановлення за [TESTING](../TESTING.md) із `packages/agent/bun.lock` дозволило дійти до Oxlint. У `c74d17ea` [хук](../tooling/knip-precommit.ts) пояснює, який пакет і версія потрібні. У межах B9 перевірити, що підготовка залежностей для збірки й pre-commit однакова. На чистому індексі зберегти вихід кожного етапу та підтвердити незмінність індексу в `knip-precommit.test.ts`.

**Архітектурний борг.** [Baseline](../lint-hash-baseline.json) містить відомі порушення. Зелений хук означає проходження гейта для конкретного знімка. Для вибору задачі перевірити залишок за правилом і файлом. Директиви в коді обліковувати окремо. [Стратегія v4 і v5](../../../docs/reports/Прискорення%20чистки%20архітектурного%20боргу.md).

Для кожного пакета змін звіряти той самий набір файлів і правила до та після. У `packages/agent` команда `bun run lint:anti-slop` перевіряє робоче дерево. Окремо перевіряти індекс через хук. Критерій закриття кожної групи — нуль спрацювань її правил, відсутність нових помилок і проходження відповідних тестів без послаблення правил.

#### T3 Workflows — spike-и host adapter (L1 і одинична видача writer)

**Spike-и — достроково як докази, вмикання — після flow.** Spike-и T3 можуть іти до завершення агентського flow як підготовка доказів за умовами поправки 2026-12-11 до рішення 6 (без змін Source і без вмикання `t3`); будування/вмикання перемикача — за рішенням 17 після A+B і всіх передумов; Execution Catalog не гейтить (прийнятий ризик повторного базування після Catalog Task 9). Порядок P0 не змінюється. У режимі T3 усі агентські дії виконує T3 через брідж, runtime лише фіксує дії. P-позначка визначиться окремим рішенням про ранг після spike (рішення 6). [План](plans/host-integration.md) · [Рішення](decisions/host-integration/t3-workflows-adapter.md)

#### Windows — час підготовки stopped-source

**Знімок залежностей Windows, Bun 1.5.0.** На 12 свіжих інсталяціях
із зафіксованим lock (по 4 на варіант, 7 587 файлів) отримано однакові
впорядковані записи з SHA-256. Медіани часу для 128, 64 і 32 читачів
становили 2 910, 2 797 і 2 814 мс, процесорного часу — 1 922, 1 969
і 1 976,5 мс. Обрано 32 читачі по 64 КіБ. Пік одночасно відкритих
файлів залежностей зменшився зі 128 до 32, буферів — з 8 до 2 МіБ.
У чотирьох повторних читаннях уже відкритого раніше набору медіана
зросла з 403,5 до 425,5 мс. Контролер створює знімок одразу після
інсталяції. Перевірка готового пакета використовує окремий синхронний шлях.

**B6 · бюджет підготовки перевірено на Windows.** Після збірки SDK хеші
`bun.lock` і `dist/portable/bun.lock` збіглися. Фільтр `public stopped capture
preserves failure` пройшов за 34,98 с. Два повні прогони
[stopped-source-capture.test.ts](../tests/stopped-source-capture.test.ts)
завершилися успішно за 208,81 і 207,28 с, по 44 тести. Підготовка з перевіркою
зайняла 23,27 і 22,95 с за ліміту 60 с, з них інсталяція 4,29 і 4,52 с,
знімок 3,24 і 3,28 с. Причину історичного таймауту не відтворено.

За профілем `9d2e5acd2` кваліфікація повторювала 28 проходів по 383 файлах.
Перевірки предків і посилань до й після читання збережено. Подальше
прискорення належить [знімку runtime](#runtime-код-і-конфігурація--один-доказ-на-операцію).

#### Pre-commit — перевірка вхідних даних

**P1 · L · одна межа за крок.** У [Host](../src/host-state.ts) прибрано останній виняток `no-runtime-typeof` для перевірки TaskSource (`9b7caac4e`). У CLI такого винятку немає. Наступну межу обирати з поточного звіту. Той самий парсер і його тести належать одній задачі.

1. Знайти схему власника для кожної групи. Перевіряти вхід один раз на відповідній межі, передавати далі перевірене значення. Зберегти ліміти, точні ключі, порядок відмов і перевірку прав перед зміною стану. Не замінювати перевірку даних приведенням типу.
2. Звірити валідні запити, масиви замість скалярів, відсутні поля, некоректний JSON і незмінність стану після відмови в `run-entrypoint.test.ts`, `terminal-owner-release.test.ts` та `bun/host-state.test.ts`. Окремо обліковувати тести й інструменти, де межі відрізняються.

#### Pre-commit — типи аргументів, результатів і записів

**P1 · L · одна сім’я даних.** Почати з `no-unknown-parameters` або `no-unsafe-dictionary-type` у producer. Простежити повернене значення до споживача, включно з `no-known-value-widening`, `no-unknown-returns` і `no-object-parameters`. Вже переведений на схему `parseReleaseFileIdentity` повторно не планувати.

1. Почати з аргументів і результатів команд у [run.ts](../bin/run.ts), записів [Host](../src/host-state.ts) та [SQLite покриття](../tooling/coverage-cli-sqlite.ts). Використовувати контракт власника запису, виведення типів і точні варіанти результату. Зовнішні дані розбирати до доступу до полів. Зберегти відмінності між порожнім значенням, відсутнім рядком і помилкою читання.
2. Вхід `DecisionRecord` у [рішеннях дослідження](../src/research-decision.ts) переведено: `validateDecisionRecord` — єдина точка для неперевірених даних, внутрішні валідатори приймають `CanonicalJsonValue`, відмови закріплено в `research-decision-record-validation.test.ts`. Параметри [research-journal-contract](../src/research-journal-contract.ts) також переведено: сирі дані перевіряє `asRecord`, відмови закріплено в `research-journal-input-validation.test.ts`. Залишок: ланцюжки приведень у фікстурах. Будувати негативні приклади як фактично некоректні входи. Підтвердити перевірку типів, `run-entrypoint.test.ts`, `bun/host-state.test.ts` і тести відповідного споживача. Для тих самих входів звірити серіалізацію, digest і відмови.

#### Pre-commit — імена, читабельність і необов’язкові поля

**P2 · S · перевірити залишок.** Для `require-readable-spacing` звірити `observed-evidence-references.ts`, `runtime-timing.ts` і `mutation-evidence.ts`. Інші зміни нижче застосовні лише за фактичної діагностики.

1. Перейменувати локальні змінні за роллю в [CLI-тестах](../tests/run-entrypoint.test.ts) та [знімках сесії](../src/orchestration/session-engine-snapshot.ts). Окремо перевірити порожні рядки в [доступі до файлів](../src/config/safe-repository-access.ts) і `stopped-source-capture.test.ts`. Зберегти публічні назви та захищені перевірками конструкції.
2. Для умовного додавання полів у [Host](../src/host-state.ts) та [пакеті розробки](../src/orchestration/admitted-development-packet.ts) порівняти наявність ключів, порядок, JSON і digest для обох гілок. Відсутнє поле має лишитися відсутнім. Запустити `bun/host-state.test.ts` та `admitted-development-packet.test.ts`, форматування і повний профіль Oxlint.

#### Контракти — єдині примітиви перевірок

**P1 · M · залишок.** Власники: [check-primitives](../src/contracts/check-primitives.ts) для SHA-256 і версій релізу, [predicate-primitives](../src/contracts/predicate-primitives.ts) для `hasExactKeys` і `joinedKeysMatch`. Слабші варіанти мають окремі імена. Зміну допуску вести окремо за [специфікацією](system-specification.md).

| Родина         | Варіанти, які не можна змішувати                                                                                                                                                                                                                                                   | Залишок                                                                                                                                                                                                                                                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Digest         | `SHA256_HEX`, `sha256Hex`. `releaseDigest` і rebind `sha` приймають ширший `BinaryLike`                                                                                                                                                                                            | `execution-catalog`, `standalone`, `coverage-cli-prepared-inputs`, `development-controller-qualification`, `mutation-map-reporter`, `mutation-test-preload`: pre-commit не має придатного доказу. `bun-coverage-preload` і атестований `fs-safe-native-import-boundary` лишаються самодостатніми. JSON schema `pattern` лишаються рядками |
| Версія         | `STABLE_VERSION` і `stableVersionParts` без провідних нулів, `LOOSE_VERSION` їх допускає                                                                                                                                                                                           | Копій regex у `src`, `bin`, `tooling` немає. JSON schema `pattern` лишаються рядками                                                                                                                                                                                                                                                      |
| `exactKeys`    | `hasExactKeys`: лише власні enumerable string keys. `joinedKeysMatch` слабший: ключ із роздільником замінює два, тому роздільник кожного guard зберігається. `Reflect.ownKeys` у Completed і runtime-code rebind. Лише plain record у continue-initial-source та historical rebind | Guards із готовим рядком очікуваних ключів (`session-engine-snapshot`, `coverage-shard-eligibility`), разові inline-порівняння, порівняння без `join` в `execution-catalog`, `edictum-boundary`, `contour-progress`                                                                                                                       |
| `StateVersion` | Правила полів: `hasPositive…` (з digest), `hasSafe…` (будь-яка safe revision), `hasUnhashed…`, `hasUnchecked…`, `hasCoercedPositive…` (типізовані значення). Перевірка запису й ключів лишається у викликача                                                                       | Одиничні варіанти: невід’ємна (capture-completed), додатна без digest-перевірки (ledger). Парсери з окремими повідомленнями (expired issued, task-source binding), zod-схеми                                                                                                                                                              |
| Рівні ризику   | `SECURITY_RISK_FLAGS`                                                                                                                                                                                                                                                              | Копій переліку немає                                                                                                                                                                                                                                                                                                                      |

#### Точні ID файлів у release-доказах

**P2 · S · збережені ідентичності переведені на точні рядки у v0.1.40.** [Формат і старі записи](system-specification.md#saved-file-identity). У `.agent/work` цього репозиторію обидва retarget у фазі `complete`, записів native-delivery-evidence немає.

1. **Rollback.** Повернути коміт. Плани retarget старий код читає. План native-delivery-evidence з рядковими ID він відхилить без змін у файлах: завершити таку операцію новим кодом до відкату.
2. **Перевірки під час виконання · Source `6e393e26b`, після v0.1.40.** [release-local.ts](../../../tooling/agent/release-local.ts) і [release-ci-evidence.ts](../../../tooling/agent/release-ci-evidence.ts) порівнюють точні ID та наносекунди. [Регресія](../tests/release-file-identity.test.ts) перевіряє заміну файла з однаковими байтами та сусідніми ID понад 2^53. SDK використовує [ownedDirectoryIdentity](../tooling/owned-staging.ts).

#### Repair-інструменти — власник і умова вилучення

**P2 · M · інвентар складено 2026-12-25; власник і умови чекають рішення.** Вхід Execution Catalog Task 9. Жоден інструмент не має записаного власника, дати чи умови вилучення, яких вимагає правило final-state. Разом 8,2 тис. рядків. Нічого не видалено.

«Cohort» — те, що знайдено в `.agent/work` цього репозиторію за schema планів і запитів. Репозиторії споживачів і бази Host не перевірялися, тому «не знайдено» не доводить відсутності. «Beforeimage» — за читанням коду.

| Інструмент                                                                                                                                                                                                 | Виклик                                                                          | Cohort тут                    | Beforeimage в інструменті           | Пропонована умова вилучення                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------- |
| [release-retarget](../bin/repair-release-retarget.ts) (1867)                                                                                                                                               | reconcile-artifacts; `release-local.ts` імпортує `stageNativeRetargetCandidate` | 2 операції, обидві `complete` | custody і beforeimage публікації    | Спочатку перенести staging у власника релізу; repair — після terminal усіх операцій    |
| [native-delivery-evidence](../bin/repair-native-delivery-evidence.ts) (1491)                                                                                                                               | reconcile-artifacts; release tooling імпортує перевірку settled                 | не знайдено                   | custody і release beforeimage       | Спочатку забрати перевірку settled з release tooling                                   |
| [historical-terminal-synthesis-capture](../bin/historical-terminal-synthesis-capture.ts) (1140)                                                                                                            | `run.ts`                                                                        | не знайдено                   | не знайдено                         | Немає Work із незахопленим historical synthesis                                        |
| [research-records](../bin/repair-research-records.ts) (757)                                                                                                                                                | reconcile-artifacts; `forward-update-prepare.ts`                                | не знайдено                   | `before_sha256` записів і changelog | Немає записів зі старою identity джерела                                               |
| [historical-normalization-resume](../bin/historical-normalization-resume.ts) (596)                                                                                                                         | `run.ts`                                                                        | не знайдено                   | не знайдено                         | Немає Work з незавершеною historical normalization                                     |
| [delivered-work-continuation](../bin/repair-delivered-work-continuation.ts) (305) і [код](../src/orchestration/delivered-work-continuation-repair.ts) (523)                                                | reconcile-artifacts                                                             | не знайдено                   | лише в коді пакета                  | Вилучити тільки CLI і план repair: тип і перевірку квитанції імпортують runtime-модулі |
| [work-state](../bin/repair-work-state.ts) (132)                                                                                                                                                            | reconcile-artifacts                                                             | не знайдено                   | не знайдено (пише Host)             | Немає Work зі старим schema стану                                                      |
| [read-only-dispatch](../bin/read-only-dispatch-repair.ts) (76), [код](../src/orchestration/read-only-dispatch-repair.ts) (382), [reconcile-readonly-dispatch](../bin/reconcile-readonly-dispatch.ts) (313) | reconcile-artifacts; код імпортує `host-state.ts`                               | не знайдено                   | не знайдено                         | Немає pending readonly dispatch старого формату                                        |
| [synthesis-observation-correction](../bin/synthesis-observation-correction.ts) (644)                                                                                                                       | reconcile-artifacts; [installation](installation.md)                            | не знайдено                   | preimages плану                     | Немає синтезів із помилковим observation                                               |

Поза первинним переліком лишається [reconcile-synthesis-qualification](../bin/reconcile-synthesis-qualification.ts) (~2,2 тис. рядків) з тим самим входом reconcile-artifacts: власник має вирішити, чи це тимчасовий repair.

1. Власник: призначити відповідального, підтвердити cohort (разом зі споживачами), умову й дату для кожного рядка. Інструмент без активного cohort видалити в межах Task 9.
2. Спільне читання й запис заморожених планів (ручні писачі `O_EXCL` замість `SafeRepositoryAccess.writeExclusive`) робити лише для інструментів, що лишаються, після перевірки еквівалентності fsync і режиму 0600.

#### Runtime-код і конфігурація — один доказ на операцію

Порівняння двох версій runtime перевіряє обидва вхідні digest і до 512 шляхів
в об’єднанні. Прибрано чотири обчислення digest тимчасових списків.
На Windows для 383 шляхів і шести змін медіана порівняння зменшилася
з 3,14 до 1,51 мс проти `5f8a1cd49` (60 почергових вимірів кожної версії
після 10 прогрівів). На 128 парах результати збіглися. Замір охоплює лише
порівняння в пам’яті. Вартість читання файлів у варіанті (в) лишається відкритою.

**P1 · M · пункти 1–2 очікують рішення власника специфікації; варіант (в) його не потребує.** Пункти 1–2 не реалізовано: один знімок на `run` прибирає повторні перевірки байтів, тобто послаблює допуск. За читанням коду (без виміру):

- `--renew-lease` і `--recover-expired-lease` у [run.ts](../bin/run.ts) читають пакет і повторно перевіряють `runtime.digest` у `verifyCurrent`, який [host-state.ts](../src/host-state.ts) викликає всередині транзакції під producer fence. `renew-lease` має ще попередню перевірку через `assertAdmittedRuntimeCodeCurrent`. Доказ, побудований до транзакції, не побачить підміну байта між читанням і записом.
- `runtimeSource` в [admitted-session-execution](../src/orchestration/admitted-session-execution.ts) перевіряє пакет заново при кожному запиті ревізії від kernel. Зі збереженим доказом ця функція стає константою.

Тому вимога «не більше одного знімка на `run`» суперечить вимозі «тести підміни падають як раніше». Варіанти для рішення: (а) один знімок на фазу — до транзакції та окремий свіжий під fence; доказ передавати лише між перевірками без ефекту між ними (таких пар за читанням `assertAdmittedRuntimeCodeCurrent`, renew і recover не знайдено); (б) явно прийняти вікно між знімком і записом у специфікації; (в) прискорити сам знімок без зменшення кількості перевірок. Рекомендовано (в).

Кожна перевірка поточності runtime-коду заново будує перелік шляхів і знімок 271 файла пакета. На Windows вимір аудиту 2026-12-13 дав ~33 мс для `runtimePackageCodePaths` і медіану ~192 мс для `snapshotRuntimePackageSources`. Виклики є в `local-work-admission`, `admitted-session-execution` (через `assertAdmittedRuntimeCodeCurrent`, сім викликів у `run.ts`), `terminal-assurance-evidence`, `host-state.ts` і `runtime-code-rebind`, тож один `run` платить двічі-тричі. `terminal-assurance-evidence` уже повторно використовує `parent?.codePaths`. `loadRuntimeConfig` має понад сто викликів і щоразу перечитує байти конфігурації через перевірений читач.

1. Будувати `{paths, digest}` один раз на межі операції та передавати до допуску, перевірки, assurance і rebind. Так само передавати вже завантажену конфігурацію. Кеш на рівні процесу не вводити без рішення власника специфікації.
2. Лічильник у тесті: один `run` викликає `snapshotRuntimePackageSources` не більше одного разу. Digest і відмови не змінюються, тести підміни байта й відсутнього файла падають як раніше.

#### CLI — спільний розбір аргументів і точка входу

**P2 · M · після рішень щодо [repair-інструментів](#repair-інструменти--власник-і-умова-вилучення).** Десять reconcile- і repair-команд мають власний цикл пар `--key value`, перевірки `--kind`, режиму, абсолютного кореня й ID; `requiredOption` повторено сім разів із п’ятьма формулюваннями. [reconcile-cli-contracts](../bin/reconcile-cli-contracts.ts) уже обслуговує три з них. Точка входу має два стилі main-guard, ручний повторний запуск у Bun у п’яти командах і щонайменше шість форм `{status: 'blocked'}`.

1. Додати `parseReconcileArgs` у `reconcile-cli-contracts.ts` з callback для повідомлень команди. Команди з іншою граматикою (`documentation-clear`, `configure`, `clean-init`, `historical-*`) не переводити.
2. Спільний вхід CLI (довідка, повторний запуск у Bun, відображення помилки в код виходу) вводити лише після контрактних тестів чинних JSON-відповідей, бо вони публічні. Очікуване скорочення — близько 400 рядків.

#### Tooling — спільний запуск процесів і подвійні реалізації

**P2 · M.** Близько 15 обгорток `spawnSync` для git і процесів у `tooling` та `tooling/agent` відрізняються лише таймаутом, кодуванням і повідомленням. Подвійні реалізації: `verifyForwardReviewSet` у [bin](../bin/forward-review-proof.ts) і [контролері](../../../tooling/agent/controllers/forward-review-proof.ts) з диференційним `tests/agent/forward-review-shared.test.ts`, читання файлів у трьох forward-контролерах, `committedResourcePaths` і `standaloneResourcePaths`, `identities` у `build-package.ts`.

1. Додати `tooling/process.ts` з `runSync` і `git`; `bin` зберігає власний захищений `committedGit`. Повідомлення з `UNKNOWN` передавати параметром.
2. Контролер реекспортує перевірку з `bin`, диференційний тест замінює один тест на тих самих фікстурах. Очікуване скорочення — близько 300 рядків.

#### CLI run.ts — чисті перевірки в src і декомпозиція run()

**P3 · L · залишок.** Родини чистих перевірок run винесено в `src/contracts/run-*.ts`. Спеціальні режими, поточність ініціалізації, task-source, вибір work item, staged witness і відновлення та поновлення lease стали окремими функціями [run.ts](../bin/run.ts). `run()` досі має близько 3 700 рядків: основний потік від перевірки `--inspect` має спільні локальні змінні та власність ledger.

1. Розкласти основний потік за гілками admission, issue, report і correction без зміни порядку ефектів та повідомлень.
2. Перевірки з `fail()` і `JSON.parse` лишаються в `bin`: хук вимагає для нового `src` модуля зі зовнішнім JSON schema decoder. Переносити їх разом із декодером окремим рішенням.
3. Статичні імпорти `run.ts` не повинні тягнути пакетні залежності: `run --help` працює без них ([scope-help-parity](../tests/scope-help-parity.test.ts)).
4. Чисті guard-функції `runtime-config-rebind.ts` ще не переносились.

#### Тести — спільний scaffolding і незалежні оракули

**P2 · L.** Оцінка скорочення без втрати діагностики — 3,5–4,8 тис. рядків, впевненість низька або середня. 91 файл вручну зберігає корінь фікстури при відмові: 494 прапорці, 215 умовних видалень, Windows-retry скопійовано в 9 файлах. 30 копій `isUnknownFunction`, 15 копій читання властивостей і 54 локальні `sha256`. 131 `expect` будує очікуване значення продуктовими `canonicalJsonDigest`, `canonicalJson` або `runtimeConfigDigest`; `source-preflight.test.ts` копіює продуктовий список рівнів ризику.

1. Додати `withRetainedRoot`/`withTempRoot` у `tests/helpers` і розширити `untrusted-call.ts`, переводити споживачів пакетами. Кластери `project-configuration-rebind-binding.test.ts:288–479`, `bun/service-operation-handoff.test.ts:1222–1663` і `runtime-config-rebind-fixture-lifecycle.test.ts:527–1317` зробити табличними з назвою й діагностикою кожного випадку.
2. Очікувані digest будувати незалежно через `node:crypto` над еталоном, складеним у тесті. Кількість виконаних сценаріїв не зменшується, кожна відмова зберігає своє повідомлення.

#### Тести — файли без явного запуску

**Закрито на `acfd648a8`.** Повний прогін Windows пройшов за 1271 с
(408 файлів, 412 процесів, без виключень). Чотири набори
`run-entrypoint-mutation*` виконали 46 випадків без помилок і пропусків.
У `configured-context` виконано 10, пропущено 4. У
`recover-issued-source-report-cli` виконано 2. Це функціональний прогін.
Числова кваліфікація залишається окремою.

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

[v0.1.42](https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v0.1.42)
з `8c420a595` опубліковано й встановлено штатними скриптами у Windows і WSL
AlmaLinux-10. Версії та SHA-256 звірено. Операція `local-abe4b883-fb3b-4329-868c-cb28f13b4fdc`.
Команда `scope` повернула однаковий digest для `packages/agent/TESTING.md`
у Windows і на файловій системі Linux. Для WSL використовувати власну файлову
систему Linux. На `/mnt/d` у v0.1.41 зафіксовано `renameat2 RENAME_NOREPLACE: EINVAL`.
На встановленій Windows-версії пройшли 27 перевірок відновлення власника
на тестових даних. A2b.2 і A3b потребують окремих реальних спроб.

[CI 51870901096](https://github.com/pomazanbohdan/vida-stack-lite/actions/runs/51870901096)
підтвердив точне повторне використання кешу Linux між перевіркою і збіркою
та Windows між збіркою і публікацією. На наступній потрібній поставці з тим
самим lockfile, Bun і bunfig звірити ID кешів між запусками за
[інструкцією](installation.md). Повторно виміряти час від початку відновлення
до завершення інсталяції залежностей публікатора. В одному порівнянні цей
інтервал зріс із 5,18 до 10,33 с, хоча сам Bun скоротив час із 4,93 до 3,38 с.

Технічна установка не дає Runtime acceptance.
Версію 0.1.38 списано без тега й релізу, тег захищено ruleset 30469277.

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

## Agent: можна робити зараз

За пріоритетом, без зовнішніх передумов. Source не заморожено, доки не почато Checkpoint A.
За [межами роботи](#черга-виконання-agent) планові зміни належать періоду після B2,
тому пункти 3–7 брати лише за окремим запитом.

1. P0 — [A2b.2 і A3b](#черга-виконання-agent) на тій самій поставці.
2. P1 — A4-L2: [pending, архівні читачі capture та активація](#черга-виконання-agent); перед активацією перевірити відновлення і зробити резервну копію.
3. P1 · M — прискорити знімок [runtime-коду](#runtime-код-і-конфігурація--один-доказ-на-операцію) без зменшення кількості перевірок (варіант в).
4. P1 · L — pre-commit: [вхідні дані](#pre-commit--перевірка-вхідних-даних), [типи](#pre-commit--типи-аргументів-результатів-і-записів), по одній межі за крок.
5. P2 — [B9 і pre-push](#agent-quality--whole-product-докази), [Runtime Task 3](#runtime-task-3--залишкова-кваліфікація-clean-init)–[5](#runtime-task-5--залишкова-clinative-parity).
6. P2 · M — [спільний запуск процесів](#tooling--спільний-запуск-процесів-і-подвійні-реалізації), [тестовий scaffolding](#тести--спільний-scaffolding-і-незалежні-оракули).
7. P3 — [декомпозиція run.ts](#cli-runts--чисті-перевірки-в-src-і-декомпозиція-run), [імена та необов’язкові поля](#pre-commit--імена-читабельність-і-необовязкові-поля).

**Рішення власника:** owner і scope AC-37/39 та `.vida`; старт Execution Catalog; допуск версій із провідним нулем; варіант для runtime-знімка; власник і умови вилучення repair-інструментів; доля [двох недоступних дослідницьких записів](#документи--застарілі-статуси-та-якорі).
