# Runtime next actions

Owner: repository maintainers. Updated: 2026-12-07.
Class: derived task queue for Agent, Plugin and Powers. The [system specification](system-specification.md),
[development lifecycle](../instructions/development-lifecycle.md) and
[testing policy](../TESTING.md) retain their contract ownership.

## Active task list

| Контур | Записів | Перша робота |
| --- | ---: | --- |
| [Agent](#agent) | 19 | Завершити свіжий цикл Task 6, далі єдиний контур якості |
| [Powers](#powers) | 14 | Закрити перевірку поточних змін vp-mode та підготувати H1 sign-off |
| [Plugin](#plugin) | 0 | Перевіряти Codex у контурі, який змінює його інтеграцію або поставку |
| Разом | 33 | Кожен заголовок задачі рахується один раз |

Для Agent діє один активний цикл поставки. Чинний план ставить причинні дефекти (P0) перед оптимізаціями (P1) і роботами з каталогом (P2). Незалежні борги якості мають власні умови запуску. Підготовку доказів для інших задач можна вести окремо. [Рішення про цикл](decisions/work-items/runtime-first-development.md) · [Task 0](plans/execution-catalog-and-teams.md#task-0--freeze-the-execution-boundary-and-causal-prerequisites)

До кожної задачі застосовуються її посилання на план або AC. Перед дією прохід від джерела до критерію перевірки йде через [requirement routing](../instructions/requirement-routing.md), для виданих дій діє [development lifecycle](../instructions/development-lifecycle.md), для результатів тестів — [TESTING](../TESTING.md). Powers використовує власні [AGENTS](../../powers/AGENTS.md) і [acceptance ledger](../../powers/docs/acceptance.md).

| Дія | Застосована інструкція vp-mode | Перевірний результат |
| --- | --- | --- |
| Інвентаризація | `dispose-of-a-research-finding-by-what-the-source-settles` | Звірений фактичний стан за планом, AC, commit або квитанцією |
| Зведення | `keep-each-fact-in-one-place` | Один запис на результат і посилання на власника вимоги |
| Декомпозиція | `break-down-tasks-that-are-too-large`, `check-the-task-breakdown-is-mece-at-the-requirement-level` | Кроки з окремими виходами, залежностями й перевірками |
| Валідація | `a-self-reported-table-is-not-the-evidence`, `a-skipped-gap-is-an-unverified-requirement-not-a-resolved-one` | Звірка всіх записів із джерелами, перевірка структури та збережені відкриті GAP |
| Поставка | `build-once-and-promote-the-same-artifact` | Звірений артефакт CI, встановлення й post-install readback |

### Agent

#### Runtime Task 6 — профілі, поставка і звичайна задача

**P0 · v0.1.32 поставлено й встановлено у Windows та WSL. Приймання Task 6 відкрите.** Для `a64f7283` підтверджено Source assurance, обидві нативні збірки та хеші дев’яти файлів релізу. [Докази поставки](../../../.agent/work/task6-delivery-v032-r172/WORK.md) · [План Task 6](plans/runtime-project-model.md#task-6--temporary-end-to-end-acceptance-and-delivery)

1. **Кандидат перевірено у WSL.** Збірка й штатний pre-push пройшли на `a000b331`. Профіль `release-source-assurance/v1` зафіксував 245 успішних перевірок і 2 пропуски. [Команди перевірки](../TESTING.md#completion-commands)
2. **Встановлену 0.1.32 перевірено на ізольованих проєктах.** У WSL пройшли 56 викликів для WorkItem, конфігурації, відновлення clean-init і зміни профілю. Ще 12 викликів у WSL підтвердили приклади CLI та точне збереження всіх затверджених полів Agent, Codex і Powers в init і плані configure. Чотири відповіді help у Windows збіглися з WSL. [Матриця WSL](../../../.agent/work/task6-current-runtime-v032/acceptance-readback.json) · [Приклади CLI й повна модель](../../../.agent/work/task6-installed-help-r179/WORK.md)
3. **Пару v0.1.30 замінено з чинним захистом тега.** Попередня операція зберігає результат `UNKNOWN`. Публікація наступної версії завершена, правило старого тега активне, `VIDA_NATIVE_CI_ENABLED=false`. [Порядок заміни пари](installation.md#quick-windows-build-and-system-command-reference)
4. **Реліз v0.1.32 поставлено й встановлено.** CI сформував обидва артефакти з `a64f7283`. Хеші встановлених Windows і WSL виконуваних файлів збігаються з квитанцією публікації. [Квитанції поставки й установки](../../../.agent/work/task6-delivery-v032-r172/WORK.md)
5. **Свіжа звичайна задача досягла локального `DELIVERY`.** Історичний пілот відновив прострочену оренду зі збереженим дайджестом Journal. У свіжій WSL задачі `install.ts` встановлений v0.1.31 відхилив стару версію Journal і прийняв доповнений план, правку, дві валідації, незалежний тест, три фінальні рецензії та їхні зворотні підтвердження. Host підтвердив `DELIVERY` без незавершених дій. Квитанції збережено в `.agent/work/task6-native-ordinary-r120/WORK.md`. [План Task 6](plans/runtime-project-model.md#task-6--temporary-end-to-end-acceptance-and-delivery)
6. **Закрити решту доказів і приймання.** Окрема фікстура підтвердила два повернення одного Work на доопрацювання за 12 викликів. На Windows 0.1.32 вісім викликів підтвердили відновлення WorkItem після часткового запису, точний повтор і порожню чергу після відновлення. Звірити решту матриці й числових перевірок. Зафіксувати користувацьке приймання за перевіркою поставленої версії. [Два доопрацювання](../../../.agent/work/task6-delivery-v032-r172/installed-corrective/summary.json) · [Відновлення WorkItem у Windows](../../../.agent/work/task6-installed-windows-r178/summary.json)

У встановленій 0.1.32 інтерактивний init відхиляє часткову custom-ієрархію WorkItem. Локальний кандидат запитує пропущені поля й проходить п’ять перевірок через публічний CLI у WSL PTY. 67 зосереджених тестів пройшли. Діагностика init-product-input.ts підтвердила 100% рядків, операторів, функцій і гілок. Чотири таймаути за лімітом 5 с відтворено на ext4. На WSL tmpfs після прив’язки YAML до ізольованого образу bun-cli-init пройшов 160/160 на 02987baa. Розширена вибірка на 76e60f52 пройшла 194/194 за 92,48 с без таймаутів. Покриття гілок контуру зросло з 517/867 до 706/867, а в init-core.ts із 222/551 до 411/551. Поставка виправлення й повна числова кваліфікація відкриті. [Дефект і перевірка](../../../.agent/work/task6-interactive-init-r180/WORK.md) · [Попередній звіт](../../../.agent/work/task6-init-timing-r181/WORK.md) · [Розширений звіт](../../../.agent/work/task6-init-coverage-r182/final-contour-evidence.json)

У локальному кандидатові 8efdfc53 команди init і configure plan коректно скасовують ввід, навіть коли Ctrl+C або Ctrl+D надійшов разом із попередньою відповіддю. Усі вісім перевірок реального термінала у WSL повернули код 130 і зберегли цільові каталоги порожніми. Прогін bun-cli-init пройшов 199/199. У init-terminal.ts покрито 18/18 функцій і 29/37 гілок. [Виправлення й перевірки](../../../.agent/work/task6-terminal-cancellation-r183/WORK.md)

Підготовка clean-init у 759148f0 повторно використовує перевірений список збережених файлів. У контрольному сценарії v2 кількість розборів журналу зменшилась із трьох до двох. Розширений тест підтвердив збереження налаштувань з архіву та відмову перед записом після зміни його байтів. У прогоні bun-cli-init пройшли 199/199 тестів. Покрито 134/147 функцій і 420/547 гілок init-core.ts. [Перевірки clean-init](../../../.agent/work/task6-clean-witness-r184/WORK.md)

Перед відмовою звичайного init за наявності повного набору виходів і журналу кількість перевірок наявності журналу зменшилась із п’яти до чотирьох. Підготовка збережених виходів використовує вже перевірений SHA-256. На `46c54985` пройшли 200/200 тестів `bun-cli-init`. У `init-core.ts` підтверджено 420/547 гілок. Загальна кваліфікація лишається відкритою. [Перевірки](../../../.agent/work/task6-init-observation-r187/WORK.md)

План перенесення проєкту один раз індексує файли й каталоги перевіреного інвентарю. Контроль скоротив перегляди списку файлів із семи до одного. Пройшли 24 тести плану, застосування й відновлення та 201/201 тестів `bun-cli-init` на `b32c110c`. Покриття гілок `init-core.ts` зросло з 420/547 до 424/543. [Перевірки перенесення](../../../.agent/work/task6-relocation-projection-r188/WORK.md)

Перевірка моделі в `init` порівнює нормалізовані ID й шляхи напряму. Штатний CLI на `8f306d9f` записав усі поля трьох проєктів в `AgentRuntimeConfig/v1`. Повтор підтвердив дайджест конфігурації та SHA-256 п’яти виходів. Суперечливий repository, зайвий ID і підмінений шлях відхилено до запису. Пройшли 46 суміжних тестів і 203/203 тестів `bun-cli-init`. Покриття гілок `init-core.ts` зросло з 424/543 до 437/544. [Перевірки](../../../.agent/work/task6-product-model-init-r189/WORK.md)

У `clean-init` повна перевірка журналу виконується один раз перед кожним записом. У фікстурі з перерваним створенням конфігурації лічильники двох інтервалів зменшилися з 2 і 3 до 1 і 1. Точне відновлення та повтор підтвердили sidecar, квитанцію й архів. Пройшли 27 суміжних тестів і 203/203 тестів `bun-cli-init` на `ffd7f3ef`. Покриття гілок `init-core.ts` зросло з 437/544 до 446/544. [Докази clean-init](../../../.agent/work/task6-clean-publication-r190/WORK.md)

У підготовці та завершенні `clean-init` повторна звірка читає точні байти журналу й архіву та повторно використовує первинний розбір для цього виклику. У контрольній публікації було по вісім читань журналу й архіву та один розбір архівного YAML замість восьми. Пізня зміна кожного файла відхиляється. На `b853d29f` пройшли 203/203 тестів `bun-cli-init` і три перевірки чистої ініціалізації та відновлення. Гілки `init-core.ts` охоплено на 447/542. [Перевірки журналу](../../../.agent/work/task6-clean-witness-reuse-r191/WORK.md)

Приватний Linux-кандидат з `9bc8112d` пройшов штатну збірку і звірку SHA-256. У WSL холодний інтерактивний init завершився за 5,535 с. Пройшли п’ять сценаріїв із частковою custom-ієрархією, відсутнім TTY, скасуванням і відмовою. Той самий бінарник записав усі затверджені поля Agent, Codex і Powers та зберіг хеші виходів після явного reconcile і configure plan. Поставка кандидата, решта матриці та приймання відкриті. [Перевірки кандидата](../../../.agent/work/task6-native-candidate-r192/WORK.md)

Під час init відсутній фізичний корінь тепер ідентифікується за проєктом і шляхом із моделі. На 5dc46a93 пройшли 205/205 тестів bun-cli-init. Нативний Linux-кандидат підтвердив дві відмови до запису й успішну ініціалізацію з наявними коренями. Покриття init-core.ts становить 448/544 гілок. Frozen CRAP і повна кваліфікація відкриті. [Регресії та нативна перевірка](../../../.agent/work/task6-init-missing-root-r193/WORK.md)

На приватному Linux-кандидаті 5dc46a93 пройшли 14 перевірок clean-init, включно з контрольованим перериванням у фазі initializing, відмовами для застарілого хешу й незавершеного retire, точним відновленням і повтором retire. Хеші квитанції, старого YAML і термінального журналу звірено; фінальний inspect повернув absent. [Нативний сценарій відновлення](../../../.agent/work/task6-native-clean-init-r194/WORK.md)

На приватному Linux-кандидаті 5dc46a93 звірено 32 CLI-виклики, з них 29 для всіх шести операцій WorkItem. Agent пройшов зміну типу, вкладеність, точний повтор і відновлення індексу після часткового запису. Codex і Powers видали незалежні номери, а міжпродуктові батьківські зв’язки відхилено. Інспекції всіх трьох сховищ повернули порожні черги. Записана модель збіглася з погодженими полями. [Нативна матриця WorkItem](../../../.agent/work/task6-native-work-item-r195/WORK.md)

На тому самому приватному Linux-кандидаті 5dc46a93 пройшли вісім нативних викликів для перевірки конфігурації. План зберіг усі погоджені поля Agent, Codex і Powers, повернув порожній набір змін і залишив 49 файлів фікстури побайтово цілими. В окремому проєкті apply змінив у конфігурації тільки модель executor, оновив квитанцію ініціалізації та зберіг архів операції. Точний resume підтвердив завершення за архівом, підмінені параметри відхилено, фінальна інспекція повернула no_pending. [Нативна матриця configure](../../../.agent/work/task6-native-configure-r196/WORK.md)

Регресія configure apply підтвердила роботу з квитанцією без provenance і відмову після зміни її байтів. В init на d5b19c99 кількість глибоких копій шаблона та його частин зменшено з чотирьох до однієї на проєкт. Для трьох зіставлень проєктів YAML, AGENTS.md і sidecar збіглися побайтово, а в політиці змінився лише час генерації. Прогін bun-cli-init пройшов 206/206. Покрито 142/144 функцій і 450/544 гілок init-core.ts. Повна числова кваліфікація лишається відкритою. [Регресія квитанції](../../../.agent/work/task6-configure-provenance-r197/WORK.md) · [Оптимізація init](../../../.agent/work/task6-init-project-clone-r198/WORK.md)

Тест init на 7dd04a3c підтвердив усі чотири шляхи області вимог для кореневого й вкладеного проєктів, точний повтор і штатну відмову з частковими виходами. Пройшли всі 206 тестів bun-cli-init у WSL. У init-core.ts покрито 143/144 функцій і 450/544 гілок. Окремий Windows-прогін на тих самих виробничих байтах підтвердив configure apply та один виклик withRoot для двох ресурсів з точними SHA-256. [Докази init і Windows](../../../.agent/work/task6-init-resource-paths-r199/WORK.md)

У clean-init на 25c4f3c4 прибрано повторні перевірки фази й форми запису після перевірки журналу v2. Складність і діагностичний CRAP assertCleanWitness знизилися з 53 до 47. Пройшли 206/206 тестів bun-cli-init та окремі відмови для неузгодженої фази й підміненого порядку даних. У ширшому прогоні один сценарій Host-reader перевищив ліміт 5 с на базі й кандидатові. [Перевірки свідка clean-init](../../../.agent/work/task6-clean-witness-guards-r200/WORK.md)

У clean-init на `090e30b4` журнал pending після допуску Host читається один раз замість двох. У WSL і Windows пройшли по два цільові тести, зокрема відмова до робочого callback при зміні байтів. Числова кваліфікація `bun-clean-initialization` відкрита. [Перевірки читань clean-init](../../../.agent/work/task6-clean-post-admission-read-r201/WORK.md)

На приватному Windows-бінарнику з `5f56c476` звірено 16 нативних викликів. Повний і повторний `init`, два сценарії відсутніх каталогів, неповна модель без TTY та `configure plan` дали очікувані результати. Після контрольованого переривання `clean-init` пройшли точний `resume`, повтор і `retire` зі збереженням архіву й історії. Штатна збірка та перевірка артефакту пройшли. [Windows-кандидат і докази](../../../.agent/work/task6-current-native-windows-r202/WORK.md)

В AlmaLinux штатний `bun-clean-initialization` на `725c7d03` пройшов 69/69 тестів. Сценарій із живим читачем Host вклався в 5 с. У зміненому файлі покрито 90/93 функцій і 313/342 гілок. На Linux-бінарнику з `5f56c476`, того самого коміту, що й Windows-кандидат, звірено 14 викликів `clean-init`, включно з перериванням, точним відновленням і завершенням. Числова кваліфікація й приймання відкриті. [Перевірки AlmaLinux](../../../.agent/work/task6-clean-contour-recovery-r203/WORK.md)

У `e3b6908a` наявна фікстура `clean-init` перевіряє точний завершений `resume`, відмови зі старим токеном і зміненою квитанцією та збереження байтів перед `retire`. WSL-контур пройшов 69/69, фокусований Windows-тест пройшов у межах 120 с. Покриття зміненого раніше файла зросло до 91/93 функцій і 315/342 гілок. [Точний повтор clean-init](../../../.agent/work/task6-completed-retry-coverage-r204/WORK.md)

У `69063cd5` спрощено допуск повторного `clean-init apply` до точної звірки байтів. Наявна фікстура C3 підтвердила відмову до записів при зміні байтів журналу та завершення після відновлення точного образу. Фокусована перевірка пройшла у Windows за 96,07 с, WSL-контур пройшов 69/69. Покриття гілок файла операції зросло з 315/342 до 316/338, CRAP за входом у `apply` знизився з 17 до 14. Повна числова кваліфікація відкрита. [Перевірки повторного apply](../../../.agent/work/task6-exact-pending-apply-r205/WORK.md)

Кандидат фікстур `f9de094e` повторно використовує прочитаний журнал і з’єднання Host. WSL-контур пройшов 69/69. Unit01 і Unit04 вклалися в 5 с за 2,975 та 4,124 с. Windows-перевірка відкрита після перевищення 45 с у двох сценаріях кандидата. Базовий Unit04 також перевищив ліміт. Кандидат збережено окремо від локальної гілки. [Звіти фікстур clean-init](../../../.agent/work/task6-clean-init-fixture-stability-r206/WORK.md)

У `3030cbfc` команда `clean-init inspect` читає архівну конфігурацію завершеної операції один раз замість двох. Зміна журналу після первинного читання відхиляється до перевірки архіву. Перерване архівування повертає `needs_reconciliation` і точний SHA журналу. WSL пройшов 69/69, фокусований Windows-сценарій пройшов за 71,54 с із ліміту 120 с. CRAP за входом у `inspect` знизився з 11 до 10. Чинний переглянутий бюджет CRAP для контурів clean-init та CLI init відсутній. [Докази читання і перевірок](../../../.agent/work/task6-inspect-observation-r207/WORK.md)

У `0860b65d` прибрано V1-планувальник clean-init і його файловий обхід, 333 рядки Source. Читання V1-журналів збережено. Штатні прогони WSL пройшли 69/69 для clean-init і 206/206 для CLI init. У Windows пройшли 2/2 фокусовані тести й перевірка типів 171 файла CLI. Окремий прогін `configure plan` пройшов 11/11 і покрив Windows-гілку `readPackageBinding`. Для числової кваліфікації потрібні затверджені бюджети з прив’язкою до `b549951`, повне покриття й мутаційні докази. [Зміна та перевірки](../../../.agent/work/task6-frozen-crap-baselines-r208/WORK.md)

Локальна кваліфікація цієї пари зберегла незапечатаний архів у стані `UNKNOWN`. Операція лишається для інспекції. Публічна поставка має власні квитанції у кроці 4. [Локальний стан](../../../.agent/work/task6-producer-timeout-r175/qualification-readback.json)

Ізольовані перевірки підтвердили читання історичної квитанції після зміни CAS. Встановлений Runtime окремо відновив історичний пілот після коригувальної валідації. [Перевірки переходу](../tests/delivered-work-continuation.test.ts) · [Перевірки відновлення](../tests/automatic-work-absorption.test.ts)

#### P0 — Єдиний архітектурний контур тестування Agent Runtime

Зв’язати файл, функцію, сценарій тесту й результат перевірки через один спільний AST-інвентар і чинний реєстр контурів. Надати один перегляд стану для обраного обсягу змін. [AST-інвентар](../tooling/function-inventory.ts) · [Аудит сценаріїв](../tooling/test-function-audit.ts) · [Реєстр контурів](../tooling/mutation-partitions.ts) · [Правила доказів](../TESTING.md#evidence-and-quality-gates)

1. Простежити наявні джерела від AST-ідентичності й вибраних тестів до звітів покриття, динамічного CRAP, fuzz і мутацій. Для кожного результату зв’язати ревізію, хеші файлів, тести, інструменти й фактичний статус запуску.
2. `quality:contours --file` показує покриття, AST-ідентичності та статуси з прив’язаних артефактів. Для `install.ts` звірено 33 функції та 52 результати JUnit, прив’язані до 30 AST-оголошень. Контрольний невдалий запуск зберіг 52 проходження й один збій у квитанції `FAIL`. Звірка coverage і scoped CRAP використовує SHA-256 звіту та маніфесту. [Власник проєкції](../tooling/contour-progress-cli.ts)
3. Штатний видавець відновив `CONTOUR-STATUS.json` і `CONTOUR-STATUS.md`. Для 185 записів п’яти контурів звірено історичний склад. Пройшло 260 перевірок, зокрема неповної та застарілої вибірки, пропуску, `FAIL`, `UNKNOWN` і точного повтору імпорту. Звіт містить 1 628 записів після імпорту виміру повної вибірки Host. У підсумки активних контурів входять їхні чинні вибірки. [Звіт](../../../.agent/work/core-runtime-reactivation/CONTOUR-STATUS.md)
4. AST-аудит пройшов 78/78. Два шарди `main-runtime-core` дали 240/240 проходжень і 137 AST-оголошень. У Host final assurance відкриття scope і acceptance скорочено з 14 до 8 на файл, окремий сценарій пройшов за 42,01 с. У WSL пройшли native rebind, migration wrapper, шість сценаріїв відновлення звіту Source, 14 тестів контролера й 50 перевірок допуску шардів. Історичний прогін `5f021320` збережено як `UNKNOWN` після `SIGKILL`. З окремими каталогами на WSL tmpfs Stopped Source пройшов 23/23 за 99,08 с. Попередній прогін того самого файла на ext4 зайняв 446,32 с. Два coverage-шарди `bun-host-state` пройшли 378/378 за 201 с у межах 300 с. Діагностика `658baa12` підтвердила 96,93% рядків, 96,80% функцій і 95,90% гілок `host-state.ts`. Цей зріз мав 41 непокриту функцію і 258 гілок. [Статус контуру](../../../.agent/work/core-runtime-reactivation/CONTOUR-STATUS.md#bun-host-state)
5. Підготовка terminal assurance для простроченої оренди читає reconciliation gate один раз замість двох. Окремий вимір `4ad32832` пройшов 61 тест із 779 твердженнями й зафіксував вхід у 33 з 41 функції попередньої вибірки. Серед них — відновлення corrective EXECUTE та перевірка архівних результатів writer. Для імпорту використано всі три Source-файли з реєстру. Вимір зберігає точний склад чотирьох тестових файлів і `BLOCKED` для загальної кваліфікації. [Статус контуру](../../../.agent/work/core-runtime-reactivation/CONTOUR-STATUS.md#bun-host-state)
6. Читання звіту writer зі зв’язаного TaskSource скоротило Work/Ledger із чотирьох запитів до двох, а Journal із двох до одного. Відновлення простроченого звіту використовує вже декодований Journal і перевірені Ledger-інваріанти. Штатний вимір `331b11a7` дав 378/378, додатковий `1cabc2af` — 62/62. `quality:contours --file` звірив обидві квитанції. Зіставлення однакових Source і карт лічильників для `host-state.ts` дало 1 280/1 280 входів у функції. На цьому зрізі залишилися 5 рядків, 11 операторів і 46 гілок. Для кваліфікації опрацювати ці місця й підтвердити покриття, заморожені бюджети CRAP та мутації на спільній затвердженій вибірці. [Критерії TESTING](../TESTING.md) · [Статус контуру](../../../.agent/work/core-runtime-reactivation/CONTOUR-STATUS.md#bun-host-state)
7. Відновлення простроченого звіту скоротило читання Work/Ledger із шести до чотирьох перед першою перевіркою доказу. Чотири цільові сценарії пройшли, включно з точним повтором і відмовами. Штатна вибірка `2ea5b2e9` дала 378/378, додаткова `e60c8aa7` — 62/62. Зіставлення двох звітів для тих самих байтів `host-state.ts` дало 1 278/1 278 входів у функції. Залишилися 4 рядки, 10 операторів і 42 гілки. [Статус контуру](../../../.agent/work/core-runtime-reactivation/CONTOUR-STATUS.md#bun-host-state)
8. Реєстр Host охоплює сім тестових файлів. Штатний виконавець зібрав **440/440 проходжень** у двох ізольованих процесах в одному звіті `51723584`. Результат збігся з попереднім зіставленням за всіма метриками й 42 невиконаними гілками. Історичний звіт із двох файлів зберігається зі своєю вибіркою. Планувальник перевіряє поточний перелік перед тим, як пропустити контур. [Статус контуру](../../../.agent/work/core-runtime-reactivation/CONTOUR-STATUS.md#bun-host-state)
9. Host повторно використовує Journal, уже звірений і декодований читачем SQLite. Прибрано 17 повторних обчислень SHA-256 та чотири повторні розбори JSON. Історичне читання Source використовує той самий байтовий допуск. Контроль підтвердив два декодування до правки та одне після неї. Штатний вимір `25350cfa` дав 440/440, 1 278/1 278 входів у функції та 6 222/6 260 гілок. Залишилися 4 рядки, 8 операторів і 38 гілок. [Статус контуру](../../../.agent/work/core-runtime-reactivation/CONTOUR-STATUS.md#bun-host-state)

10. Знімок TaskSource використовує один перевірений Work для вибору дерева й допуску шляхів. У фікстурі з окремим checkout запити Work/Ledger скорочено з чотирьох до двох. Квитанція v2 зберігає завершену спробу при переході й точному повторі. Штатний вимір `7800709c` дав 440/440, 1 279/1 279 входів у функції та 6 227/6 260 гілок. Непокриті 1 рядок, 4 оператори й 33 гілки. [Статус контуру](../../../.agent/work/core-runtime-reactivation/CONTOUR-STATUS.md#bun-host-state)

11. Історичний читач TaskSource перевіряє збережений `request_id` дії через спільний обмежений SQLite-читач. Два сценарії до правки приймали незбіжний ID, після правки обидва відхиляють його. Прибрано повторне декодування підготовки та повторну валідацію вже перевіреної відповіді. Вимір `52e0da09` дав 440/440, 1 280/1 280 входів у функції та 6 223/6 256 гілок. [Статус контуру](../../../.agent/work/core-runtime-reactivation/CONTOUR-STATUS.md#bun-host-state)
12. Файловий AST-аудит розв’язує реекспорти за складом пакета. Звіт `--source=bin/install.ts` містить 33 функції, загальний — 9 119. Обидва пройшли без діагностик. Регресії перевіряють неоднозначні реекспорти та пріоритет явного експорту. [AST-аудит](../tooling/test-function-audit.ts)
13. Fuzz використовує вибірки чинного реєстру й штатний захищений запуск Bun. П’ять контурів підтвердили 15 000 входів fast-check, із них 5 000 для інсталятора. Файловий перегляд показує AST-прив’язані fuzz-сценарії, їхні результати й відповідність спільних входів. Імпорт звіряє первинний JUnit, маніфест і лічильники. [Fuzz-виконавець](../tooling/run-bun-fuzz.ts)
14. У перевірці історичної квитанції Host повторно використано результат перевірки того самого Journal і декодовані байти capture. У точній фікстурі перевірки скоротилися з 36 до 22, декодування — з 30 до 15. Пройшли 10 цільових тестів, зокрема відмова при дубльованому ID. Прямий вимір і два шарди зупинились за лімітом після 354 і 426 зафіксованих проходжень відповідно. Три результати внесено до реєстру зі статусами BLOCKED/UNKNOWN. Докази у кореневому робочому записі `.agent/work/task6-testing-contour-r121/host-history-r158-proof.json`.
15. Файловий перегляд читає явно вказаний `snapshot` зі стандартного шляху реєстру за одну перевірку існування й одне відкриття. Читач мутацій перевіряє кожен унікальний артефакт із чинними межами розміру та SHA-256. Сирі потоки тепер утримуються лише під час перевірки відповідного запуску. Пройшла 261 перевірка. [Власник перегляду](../tooling/contour-progress-cli.ts)
16. Повна вибірка Host `dc54c14b` пройшла 440/440 за 217 с у двох шардах із чинним бюджетом 300 с. Для `host-state.ts` підтверджено 5 507/5 507 рядків, 1 283/1 283 функцій, 5 902/5 905 операторів і 6 224/6 256 гілок. Наступні сценарії для трьох непокритих операторів охоплюють застарілі TaskSource-прив’язки в поточному й історичному читачах і прийнятий readonly-результат у corrective recovery. Точні координати 32 гілок збережено у кореневому `.agent/work/task6-testing-contour-r121/host-current-census-r163-proof.json`. Локальний реєстр доповнено двома квитанціями. [Контур Host](../../../.agent/work/core-runtime-reactivation/CONTOUR-STATUS.md#bun-host-state)

17. Вимір Host `83db26b9` пройшов 440/440 за 244 с із бюджету 300 с. Регресії охоплюють попередню спробу TaskSource в обох читачах і відновлення після двох хвиль валідації. Для `host-state.ts` підтверджено 5 507/5 507 рядків, 1 283/1 283 функцій, 5 905/5 905 операторів і 6 227/6 256 гілок. Залишилося 29 гілок. [Доказ прогону](../../../../.agent/work/task6-testing-contour-r121/host-history-recovery-r164-proof.json)

18. Компілятор відхиляє повтор активної ролі, яка формує `ValidationReceipt/v1`, до запуску графа. Враховано фільтри ризику. Регресія відтворила пізню відмову тестувальника, а після виправлення пройшли 91 тест конфігурації й коригувальний цикл із двома різними хвилями. [Доказ перевірки](../../../../.agent/work/task6-testing-contour-r121/validator-roles-r164-proof.json)

19. **P0 · Цільові повернення на доопрацювання.** У штатному CLI той самий Work пройшов два послідовні повернення з окремою авторизацією. Перше повторило перевірку валідаторами й тестувальником. Друге видало лише тестувальника, використало дві попередні PASS-квитанції та зберегло одну прийняту спробу writer. Підміна Source або архіву відхиляється. Після прийнятого PASS відновлено прострочену оренду та підготовлено фінальну перевірку. Окремий Work зі scope на один тестовий файл видав право лише на цей шлях, прийняв дописаний тест і звільнив право запису після звіту. У ширшому Work перша корекція видала право лише на тестовий файл. Runtime відхилив звіт про зміну поза допуском і спробу розширити допуск під час повтору. Дописаний тест дав один FAIL. Друга корекція тієї самої роботи видала право лише на продуктовий файл та зберегла обидві попередні спроби. Після виправлення пройшли 2/2 тести, звільнено право запису й підготовлено фінальну перевірку повного Source. На поставленій версії ці маршрути ще належить перевірити. Докази збережено в кореневому робочому записі `.agent/work/task6-testing-contour-r121/consecutive-corrections-r168-proof.json`. [Контракт](system-specification.md#final-assurance-preparation-for-an-expired-terminal-attempt)

20. Пакет повторної корекції бере FAIL із безпосереднього попередника. Первинний план зберігає своє походження. Другий цикл після FAIL тестувальника відтворює його діагностику; підміна архіву блокує пакет. Пройшли 41 перевірка assurance/preflight, чотири коригувальні сценарії і дев’ять перевірок локального SDK. [Доказ](../../../../.agent/work/task6-testing-contour-r121/corrective-feedback-r165-proof.json)

21. Stage і native runner мають спільний допуск параметрів мутацій. Чотири несумісні запити відхиляються до читання образу. Для знімка за канонічним шляхом виходу достатньо однієї перевірки існування перед відкриттям. Пройшли 172 тести. Coverage Stage `550c2ee9` зберіг 18 історичних записів і додав діагностику прогону 52/52 та квитанцію `BLOCKED`. Цільовий запуск не виконує загальну перевірку якості. [Докази](../../../.agent/work/task6-stage-preflight-r186/WORK.md)

#### Host maintenance — Work-read і recovery guards

**P1 · повторні читання прибрано в Source.** Планування, інспекція, звільнення fence та перевірка міграції використовують Work з поточної транзакції. Вимірювання 0/1/100 Work і збережені Linux-таймаути наведено у `.agent/work/vida-open-queue-20261125/host-work-read-candidate/`. [Технічний борг Agent](#remaining-work-outside-the-implementation-plan)

1. Прив’язати перевірений Source до нативної поставки через чинного власника.
2. Контролі 0/1/100 Work підтвердили точний повтор held token і свіжу відмову після зміни Work під час перевірки дозволу на звільнення. У трьох Linux-повторах для кожного розміру після завершення звільнення й GC проба не виявила живих декодованих Work у кандидата.
3. На Source `032814cd` Linux відхилив прострочений повтор за 2,58 с при ліміті 5 с. Усі 17 тверджень і чотири суміжні сценарії пройшли. Робочі каталоги фікстур розміщено в tmpfs. [Відмова](../../../.agent/work/t6-stale-retry-r57/vida-stale-retry-r57-9txgblos/stock-verification.json) · [Суміжні сценарії](../../../.agent/work/t6-stale-retry-r57/vida-no-effect-r57-9g1m3nhi/neighbor-verification.json)
4. На 100 Work у перевіреному Source кількість читань переліку таблиць історії скоротилася зі 100 до одного за транзакційний обхід. Звільнення fence робить окремі читання до й після перевірки дозволу. Повтор відхиляє пошкоджений запис у новій таблиці зі збереженням fence. [Контролі](../../../.agent/work/t6-stale-retry-r57/history-windows.stderr)
5. Узгодження Host читає maintenance fence один раз за транзакцію імпорту, відкриття або відновлення. Контролі підтвердили скорочення з двох SQL-запитів до одного, порядок відмов, відкат імпорту й точний повтор. Два Windows-тести TaskSource звіряють канонічні ключі ресурсів за спільним контрактом. [Host](../tests/bun/host-state.test.ts) · [TaskSource](../tests/bun/task-source-resource-transition.test.ts)
6. Звільнення власника завершеного Source та відхиленої поставки використовує спільний знімок Work, Ledger і Journal. Транзакція відхиляє зміну версії Journal після знімка. Перевірено точний повтор і збереження чужих прав. [Перевірки](../../../.agent/work/t6-owner-release-r78/WORK.md)
7. Перевірки початкового й налаштованого продовження Runtime використовують один знімок Work і Ledger для історії. Контроль зі справжнім Journal зафіксував 6 → 4 точкові SQL-читання на одну перевірку Runtime. Нативний producer повторно використовує вже перевірений знімок поточної транзакції. [Перевірка](../tests/runtime-package-access-reuse.test.ts)

#### Agent–Powers runtime — AC-37, AC-39 і .vida

**P1 · окремий Agent-owned scope.** [Powers acceptance](../../powers/docs/acceptance.md) · [Runtime decision](decisions/work-items/runtime-first-development.md)

1. Визначити owner і точну scope для UI/human acceptance, похідного індексу та `.vida` cutover. Звірити залежності кожної зміни окремо.
2. Для AC-37 перевірити стан очікування відповіді користувача. Для AC-39 — відновлення з нормативних source та external references.
3. Для storage cutover підготувати inventory, backup і recovery через чинний owner до окремого дозволу. Записати виконані докази в їхніх AC.

#### Execution Catalog Task 1 — YAML і завершення кваліфікації

**P2 · кандидат, залишкові перевірки відкриті.** Структурна частина поставлена у v0.1.23. На `f9bf852c` зафіксовано 88/88 baseline тестів, 3 Killed, 4 Survived, 1 UNKNOWN і 645 не запущених мутантів. Поточний цикл поставки — Runtime Task 6. Локальні докази у `.agent/work/vida-open-queue-20261125/WORK.md`. [План Task 1](plans/execution-catalog-and-teams.md#task-1--typed-final-contracts-and-finite-compiler-obligations)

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

**P2 · заплановано після чистих contracts.** [План Task 8](plans/execution-catalog-and-teams.md#task-8--public-configinspecthelp-and-package-closure)

1. Перевірити typed list/inspect/fork/rebind/update/enable та схеми strict CLI. Вихід plan має показати target, roster і graph.
2. Кваліфікувати fresh і repeat init з усіма 13 документами, коректним default route та збереженням custom/disabled.
3. Звірити наявність schemas/templates/raw helpers у SDK і standalone. Підготувати live wiring для Task 9.

#### Execution Catalog Task 9 — cutover і вилучення legacy

**P2 · після Task 4–8 і terminal/no_pending у всьому cohort.** [План Task 9](plans/execution-catalog-and-teams.md#task-9--final-cutover-caller-migration-and-removal-of-temporary-legacy-paths)

1. Звірити весь cohort, beforeimages, фізичне storage та qualified bridge. Простежити фактичних callers за frozen map.
2. Перевести callers і live routing на один final format у межах погодженої активації.
3. Вилучити переведені legacy paths і тимчасовий repair після перевіреного cutover. Зберегти докази старих операцій.
4. Перевірити AST, package exports, resource inventory, старі формати як негативні сценарії та збереження історії.

#### Execution Catalog Task 10 — незалежна full-chain кваліфікація

**P2 · після Task 9.** [План Task 10](plans/execution-catalog-and-teams.md#task-10--independent-proof-native-delivery-and-full-chain-acceptance)

1. Прив’язати незалежні Code/Security/Requirements review і tester до фінальних байтів.
2. Перевірити disposable full-chain для трьох рівнів і fixed VIDA, disjoint Work і shared-path contention.
3. Провести штатні Source assurance, native release і перевірку встановленого артефакта через власників.
4. Кваліфікувати погоджений cohort. Записати користувацьке acceptance за фактичним тестуванням.

#### Runtime Task 3 — залишкова кваліфікація clean-init

**P2 · поставлено, кваліфікація часткова.** [План Task 3](plans/runtime-project-model.md#task-3--clean-initarchiverepair-effect-owner) · [Нативні докази](#current-delivery-cycle)

1. Розкласти невиконані fault/recovery сценарії по наявних archive, retire і receipt owners.
2. Linux підтвердив відмову при зайнятому Host fence, точний CAS до захоплення fence та чотири сценарії C3. Повторне приймання Windows залежить від завершення в межах чинних 45 с і 120 с відповідно.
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

#### Agent quality — whole-product докази

**P2 · кваліфікація на актуальних байтах відкрита.** [Відкриті сценарії](#close-whole-product-development-quality-debt) · [Правила доказів](../TESTING.md)

1. Звірити Source з поточними reports coverage і frozen CRAP та перелічити зміни inputs.
2. Відпрацювати Windows symlink/EPERM, фізичні filesystem races і native close/failure injection у scoped fixtures.
3. Підтвердити process closure і SDK lock custody зі своїми receipts.
4. Відтворити pre-push у linked worktree. Ізолювати Git-середовище fixture та перевірити збереження конфігурації основного репозиторію. Два запуски зафіксовано у `.agent/work/p0-task6-profile-rebind-20261126/push-and-merge.readback.json`.
5. Mutation запускати для окремо дозволеного contour і commit. Звірити числові результати й решту GAP.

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

Окремої черги або підтвердженого standalone delivery item для `packages/codex` немає. Codex identity перевіряється в Runtime Task 4. Підтримувані host targets входять до Powers delivery, а live CLI/package closure — до відповідного Agent завдання. [Оголошення workspace](../../codex/package.json)

### Queue reconciliation

- Рядки підготовки і sign-off H1, а також inventory й admission UUPM зведені в один результат на кожне джерело.
- Agent-owned AC-37/39 і `.vida` мають один запис у Agent. Powers зберігає власний acceptance ledger.
- AC-22, AC-34 і AC-44 розділені за різними умовами завершення. Catalog Task 0 залишається кроком, а catalog Task 6 та Runtime Task 6 мають різні результати.
- H0, H2, H3-A–R, D58 AC-84/85 і вже поставлений Runtime Tasks 1–2 мають історичні записи. Відкладений за рішенням власника D-S8-4 зберігає свою межу.
- Прибрано дві старі таблиці Powers, які повторювали задачі. Стан попередніх спроб і дати приймання можна звірити за Git, Work/Ledger/Journal та документацією Powers. [Докази Powers](../../powers/docs/next-actions.md#retained-powers-evidence-2026-11-19)

## Current delivery cycle

The [active task list](#active-task-list) owns current actions and dependencies.

Follow [one task per runtime-first delivery cycle](decisions/work-items/runtime-first-development.md).

### Retained Bun 1.4.5 delivery evidence

On installed runtime 0.1.21, inspection of
`agent-bun-145-20261120-r2`, attempt 1, returned Work 8, Ledger 146 and
Journal 19 with an expired lease, no pending actions and no recovery route.
The Source repair passed 11 focused cases, including ordinary live suspension
and release after expiry. Source and test typechecks covered 113 and 590 files.
The isolated Windows build and standalone verifier passed on Bun 1.4.5.
The in-memory readback projected release of one ticket and one claim, with
Journal 19 and phase PLAN retained. Actual ownership and delivery are open.

The wider run before package formation recorded 106 passes and six failures.
After formation, three of those six cases passed. The test-only distinct
prefix correction passed the foreign-scope refusal on a formed baseline.
In the serial Bun 1.4.5 comparison, validate reached its 60-second limit
on the baseline and passed on the candidate. Success reached that limit on
both. The candidate entered public issue at 53.0 s and its child exited on
SIGTERM at the case deadline. Devin reused the maintained readonly prewriter
fixture helper for setup. The four correction variants and foreign-scope
case then passed on the formed candidate. The implementation receipt records
success at 43.1 s and validate at 45.4 s. Independent OpenCode Go review
accepted the exact test diff and repeated success in 44.35 s with 66
assertions. The isolated preflight used published Source 8a4947a7, seven
reviewed file inputs and two scoped documentation updates. Frozen install,
typecheck, lint, SDK test inputs and 13 selected repair/provider tests
passed. The full absorption file recorded 52 passes and one workspace
projection timeout. All four correction variants and the foreign-scope
refusal passed. The projection repeat passed in 6.81 s with its unchanged
10 s test budget. The full-file timeout remains recorded. The release owner
finds 10 additional file differences outside those selected paths in the live
checkout, with broader manifest and lock changes inside the selected paths.
The repair keeps release history and admission in the canonical workspace.
The release owner prepares the version for the isolated candidate and binds
the final commit and exact Source digest before issuing both native requests.
An exact retry returns the same pair. The published 0.1.21 operation supplies
the baseline for the successor PATCH and retains its recorded assurance state.
The native issuer now binds committed Source and refuses a historical request
namespace without its own pair selection. Published-successor preparation and
issuance now require the exact preparation receipt, version-only afterimage
and committed Source lineage. The CLI fixture observed the publication
through the test GitHub boundary and retained the dirty working manifest.
Native artifact intake passed the staged-pair fixture with an existing SDK
archive. The reviewed intake correction passed 14 focused cases. The local
pack owner now publishes its retained SDK directory in one rename after
checking the dependency link, Source inventory and formation receipt. Packed
resume and custody readback check that directory before accepting the archive.
The focused SDK cases use mocked commands. Release qualification still needs
bound evidence from the actual pinned SDK build and pack, then native intake
for the same release operation.
The 5 s Windows formation test timed out on both the baseline and candidate
when configured with the same junctions. The 30 s diagnostic completed
the original test in 14.19 s. The fixture now separates pack and retarget
from the provider, refusal, integrity and assurance scenarios. The scoped
Windows repeat passed 13/13 at the configured 5 s limit. The original
failures and UNKNOWN roots remain retained. The older provider-bound
retarget fixture still reports Windows symlink EPERM on baseline and
candidate. The sealed committed intake case passed under its declared
30 s integration ceiling.
The combined absorption run on the scoped PATCH candidate recorded 48 passes
and five timeouts. A fresh validate-only fixture reproduced the 60 s failure.
The prior report returned exit 0 and the next issue child exited on SIGTERM
at the enclosing deadline. The current host's release CLI also fails at
module load because the primary checkout has a deleted SDK pack tool. Keep
the isolated Source staged for the next verified version preparation.
The isolation, process receipts,
and actual versus projected state are in
`.agent/work/agent-bun-145-20261120-r2/failed-delivery-owner-repair/WORK.md`.

| Order | Work and owner | Acceptance and check |
| --- | --- | --- |
| 1. Resolve the development gates | Root binds the clean Source baseline and candidate to Bun 1.4.5, the same environment and formed exports. Use `tests/automatic-work-absorption.test.ts` to separate fixture construction from the admission assertion. Compare each stalled correction across baseline and candidate. Record the last completed operation, child result and process closure before selecting a cause. Route any proven defect to its owner before editing. | The two-project fixture loads distinct prefixes. Admission refuses with `outside selected project membership`, creates no Work and records the one attempted admission. Each timeout has a measured boundary and a supported passing check or an explicit unresolved gate. Retain original failures and test budgets. |
| 2. Freeze the release packet | Root uses the existing release owner to select the next PATCH from verified publication and current pending state before final Source checks. Freeze the Bun pin, manifest and lock closure, the two repair files, affected checks and docs. Keep the independent dependency refresh and catalog work outside this packet. | Exact file hashes, version, currentness and scoped diff agree. The maintained frozen install, affected behavior suite, statics and applicable assurance pass on the final packet. Reuse independent evidence where its inputs still match. A required open check blocks this packet. |
| 3. Deliver and install | Root integrates the packet with normal hooks. Push requires the sidecar's separate instruction. Use the existing native CI/release owner for the authorized packet, then the maintained Windows installer on its selected public artifact. | Actual CI terminal and publication receipts bind Source, version and exact assets. Installed version, artifact hash, effective PATH and native instruction resolution agree. Preserve pending or uncertain owner effects for reconciliation before any retry. |
| 4. Recover the original owner | Through the repaired public continuation, Root refreshes the original work/attempt, configuration, ticket, claim, maintenance and Work/Ledger/Journal CAS. Use the current attributable binding at the effect boundary. | Exactly the expired owner is released. Readback retains Journal 19, phase, assurance and later queued rights. Any changed binding or unknown effect returns to its owner; the projection grants no execution rights. |
| 5. Resume Task 1 | Root prepares a fresh Task 0 packet and obtains ordinary admission/issue on the updated runtime. The assigned writer works within the issued scope and an independent validator checks the bound evidence. | Close the current structural-obligation gaps before issuing the pure YAML codec packet. Follow the [catalog implementation queue](plans/execution-catalog-and-teams.md#task-1--typed-final-contracts-and-finite-compiler-obligations). User Runtime acceptance requires its own attributable observation of the delivered version. |

Planning and acceptance criteria use the installed requirement-routing
instruction. Diagnostics use the Vida Powers root-cause and boundary-evidence
instructions. Independent proof follows the installed agent-allocation and
testing policies. Formation, installation, recovery and closeout follow the
installed development lifecycle. The checked Vida Powers selection is retained
in the repair record's `next-steps.retrieval.json`.

## Active implementation

Retained runtime-model status and evidence. The [active task list](#active-task-list) owns the remaining work and its order.

The approved full model is active in this repository. Delivered runtime
0.1.20 completed the historical Host-present adoption and public
init reconciliation. The repository prefix is VIDA. Products are agent/AGENT,
codex/CODEX and powers/POWERS. The explicit local plugin-to-codex map is applied.
The unchanged model values are in
[the approved setup model](decisions/configuration/project-config.proposed.yaml).
The filename remains stable for existing references.

| Task | Current state | Remaining work |
| --- | --- | --- |
| [Task 3, clean-init effect owner](plans/runtime-project-model.md#task-3--clean-initarchiverepair-effect-owner) | Delivered; C3 and R17/R18/R19 corrections included in current runtime | Retained local release-journal closeout and wider fault/recovery qualification; no repeat implementation. |
| [Task 4, config/context adoption and Codex identity](plans/runtime-project-model.md#task-4--configcontext-adoption-and-codex-identity) | Delivered; approved product model is active in the real repository as unified `AgentRuntimeConfig/v1` | Numeric, full-suite and wider recovery qualification remain open. |
| [Task 5, interactive init/config/help and package parity](plans/runtime-project-model.md#task-5--interactive-initconfighelp-and-package-parity) | Delivered. Private v0.1.29 artifacts passed interactive `init` and `configure plan` on Linux PTY and Windows ConPTY, including Ctrl+C and no-TTY refusal. | Wider qualification on the delivered release remains open. |
| [Task 6, full-model qualification and repository adoption](plans/runtime-project-model.md#task-6--temporary-end-to-end-acceptance-and-delivery) | Repository adoption and public init reconciliation completed on 0.1.20. The paired candidate passed SDK build, replay, adoption, configuration and staging checks on both platforms. Initialized handoff passed on Source commit `94fc1c03` with Bun 1.4.5. The Linux test took 26.3 s and the Windows supervisor recorded 105.1 s within the 120 s watchdog. The [Windows build timing record](installation.md#windows-build-timing) covers standalone compilation. | Continue functional qualification on the exact delivery commit. Qualify and install the paired native release, finish the work-operation, interrupted-recovery and numeric checks, and record attributable user acceptance. |

The [implementation plan](plans/runtime-project-model.md) describes these same
tasks. Continue still-current work through the updated installed runtime with
fresh admission and current configuration bindings; old ownership disposal
grants no successor rights. Do not repeat completed implementation or init.

LocalWorkItem creation refuses a missing owned items directory before
reserving a journal. An owned store with no operation journals requires
reconciliation before inspection reports readiness or a new operation reserves
a journal. Inspection and reservation check that every record has a creation
journal, including the current pending creation during counter recovery. A
lost journal fences exact create retry even when other history remains.
Recovery requires the persisted store owner to match.
Only a pending create in the reserved phase can advance an exact counter
reservation. A completed or publishing create refuses an equal or lower
counter before writing it. Before advancing a pending reservation, recovery
checks that the target record is absent or matches the journal postimage. It
reads the target again before proceeding with publication. Explicit root
storage uses the existing repository directory.

On Bun 1.4.5, the Linux matrix recorded 32 passes and five failures. All five
failed cases passed in fresh isolated runs, with the test updated to recognize
the Linux `ENOTDIR` response for a no-follow directory open. Windows passed
all seven focused counter, recovery and root-storage cases. Its two-product
case reached the 15 s deadline. The retained second store has its owner and
lock with the counter absent. The journal digest correction then passed
all 13 Linux recovery cases and six focused Windows controls. The receipts
and original outcomes are in `.agent/work/task6-workitem-counter-20261203/WORK.md`.

First WorkItem creation now persists its reservation before writing the owner
and counter. The first counter write reserves number 1. Exact recovery can
finish an interrupted initialization from the recorded reservation. Linux
passed all 15 recovery cases and six store controls on Bun 1.4.5. Windows
passed five initialization, recovery and root-storage controls. The
reordered-journal control still reached its 15 s limit and retained a
publishing journal with its record and index. The earlier two-product
timeout predates the initialization journal. Both fixtures remain available
for reconciliation.

WorkItem creation and recovery now reserve a number through the same path.
Creation verifies the persisted journal against the prepared operation,
then checks the exact counter bytes used to select the number. Journal or
counter drift leaves the pending operation available for reconciliation and
preserves the observed counter, records and index.

WorkItem recovery also checks that the journal postimage matches its
recorded request before attempting an effect. It derives a create from the
request and reserved identity. When a mutation's preimage is still present,
recovery derives the replacement from the request and that preimage.

On Bun 1.4.5, Linux passed all 17 recovery tests and five store controls.
Windows passed both new drift tests and both counter-interruption controls.
The Linux two-product control exceeded its 15 s limit. The grouped run
published both records. The fresh isolated run retained a pending
publication for reconciliation. Both outcomes are recorded in
`.agent/work/task6-workitem-counter-20261203/WORK.md`.

Explicit WorkItem recovery captures the repository access and validated
product model before taking the store lock. WorkItem mutations derive the
owner and storage paths from that same model validation.
Linux passed all 12 store cases and 15 of 17 grouped recovery cases. The
two recovery cases that exceeded their limits passed separately within
the same limits. Windows passed both binding and exact-retry controls.

WorkItem inspection, mutation and recovery validate the journal's encoded
filename and publication state. Only a reserved operation can publish a
missing record or replace a record preimage. If a completed operation's
record has returned to its prior bytes, recovery requires reconciliation.
On Bun 1.4.5, Linux passed 20 recovery cases and 12 store cases. Windows
passed the three refusal cases and the reserved-create recovery case.

WorkItem history retry derives the index from one inventory that matches
the verified record bytes. Pending operations recheck the record after
index publication before marking the journal applied. Recovery checks
the record again after journal publication before reporting success.
On Bun 1.4.5, Linux passed 21 recovery cases and 12 store cases. Windows
passed controls for record drift, completed history retry and recovery
after derived index publication.

New WorkItem mutations compare the target's raw bytes with the same
inventory that supplied the mutation inputs. Drift before reservation
requires reconciliation and preserves the edited record.

## Execution catalog architecture

The user's current design request selects a package baseline and repository-local
editable/enabled roles, profiles, detailed work definitions, teams and workflows.
The generic flow has three different team compositions plus one fixed VIDA flow;
all levels cover research through actual delivery verification. Parallel work
across tasks/batches retains existing ownership/CAS/UNKNOWN.

The [architecture proposal](research/configuration/execution-catalog-and-teams.md)
and [accepted intent](decisions/configuration/execution-catalog-and-teams.md)
record approved intent and architecture with conditions. The eight SWE-2 Flash /
DeepSeek 4.1 Flash formation reviews completed with APPROVE_WITH_CHANGES.
Root's revised final-state design closes their themes and Delphi's config
activation/lost-ack finding at design level. Targeted V3/V2 completed with
APPROVE_WITH_CHANGES and no Critical; Root corrected the four Important findings.
The [implementation plan](plans/execution-catalog-and-teams.md) assigns exact
owners, ordered tasks, checks and the temporary repair/removal handoff.
The earlier frozen-plan check passed on its old layout. The user's 2026-11-10
clarification now requires physical package/custom role/profile/task/team/workflow
components, file metadata and global/product kind routing. Both requested reviews
completed APPROVE_WITH_CHANGES, no Critical; Root corrected three Important:
selection dimensions, usable seed and explicit full-fork rebind. User approved
this revision and requested implementation through repository init, preserving
settings; development uses Devin SWE-2 Flash medium and validation Codex Luna
max. Old PASS does not cover these changed contracts. Luna's first-cycle
review found premature live selection/admission wiring. Root corrected Task 1
to pure final-value contracts and deferred live caller cutover to Task 9 after
qualified repair and cohort gates. Luna confirmed that boundary, then identified
a missing final project-manifest schema and package schema inventory. Root added
both to prospective Task 1; preserve the existing package version WIP. This last
scope correction is not independently re-reviewed. r17 attempt 2 synthesis is
accepted at journal revision 3 `f7064021`; the typed lease recovery was
refused with no effect, the completed-readonly release passed work2/ledger85,
and the lease is null/suspended with no successor; a
successor execution-catalog Task 1 requires fresh admission and an observed
native launch for swe-2-flash-medium via acpRegistry_devin. The configured
Luna writer still does not satisfy the user-selected Devin SWE-2 Flash
medium writer.
A fresh disposable native `init` succeeded with Luna defaults. Both
standalone 0.1.9 binaries return `unsupported artifact repair kind` for
`runtime-config`: current `reconcile-cli-contracts.ts` and
`reconcile-artifacts.ts` removed the old public rebind routes, so the
earlier selector refusal is historical. The disposable rebind inspection
issued no configuration or Source effect. Current proof:
`%TEMP%/vida-task6-profile-proof/evidence/proof-report.md`.

Root's testfix-r5 release completed: the exact original-owner operation
applied once under fresh Work/Ledger/Journal CAS, exited 0 with no
readback deviations, and released the execution lease; Work 9 retains
Ledger 86, Journal 20, PLAN phase and maintenance 0, with no Runtime
acceptance established. The packed trusted-host build passed its focused
rerun 14/14, and a disposable consumer verified exact expired-lease
release, exact replay, preserved journal and acceptance, and the refusal
cases. The same-v1 `configure --executor-model` change is implemented at
Source with Luna's independent diff review PASS. The isolated configure v1
proof is complete on the exact standalone exe (sha256 `044e51fa…`): a raw
native disposable v1 init/plan/apply changed cfg in exactly one scalar to
`swe-2-flash-medium`, the receipt digest matched, the operation archive
carried the exact before/target bindings, and exact resume replay returned
`completed` with inspect reporting `no_pending`. Luna independently verified
all three negative native applies exiting 1 — `Executor model is unchanged`
and `Public configuration plan changed` — with byte-identical cfg, receipt,
plan and `.agent` state before/after and no pending or archive effects.
Results: `.agent/work/agent-p0-bootstrap-20261118/task2-native-proof-20261118/evidence/results.json`
(sha256 `a86b78f1…f213e3`) and
`.agent/work/agent-p0-bootstrap-20261118/task2-native-noeffect-proof-20261118/evidence/results.json`
(sha256 `6a39c2d4…ae6feb`); this closeout rehashed both results files, the
no-effect manifest (`fcaab04a…`) and the exe. The proof covers only the
disposable project and HOME: the installed runtime remains non-release 0.1.9
with no live cfg replacement, and SDK closeout, delivery status and the r17
journal stay untouched. A disposable `task-execution-input-20261118` run on
the exact candidate exe (sha256 `044e51fa…bd70`) exercised native
`develop_task`/`task_execution` under a Host attempt: the writer wave
completed a T3 `acpRegistry_devin` launch binding `swe-2-flash-medium` with
`executedModel:null`, changed only `proof.txt`, passed the exact 15-byte
assertion (exit 0) and two accepted validators, and stayed inside the
disposable project. Runtime verification remained caller-reported
(`caller_report_consistency`, `test_execution_verified=false`) with no
delivery authority. The delivery child returned a terminal GAP —
`prepare_delivery` pending at journal revision 18 `pending_observation` —
because the caller-reported test receipt and absent native writer/tester
issue/report evidence are unverified; the GAP report declined (exit 1) and a
read-only inspect confirmed the same revision-18 `pending_observation` with
no repeat. Evidence:
`.agent/work/agent-p0-bootstrap-20261118/task-execution-input-20261118/evidence/{results.json,manifest.json,root-report-wave-5-gap.result.json,root-inspect-after-delivery-gap.result.json,root-inspect-after-delivery-gap.stdout.txt}`
and
`.agent/work/agent-p0-bootstrap-20261118/task-execution-input-20261118/disposable/project/.agent/work/task-exec-input-20261118/{writer-native-evidence.json,tester-native-evidence.json,delivery-gap-observation.json,delivery-gap-native-evidence.json}`.
The completed SDK export work is distinct from execution-catalog
Task 1 and claims no dispatch, live configuration or installation, or task
acceptance. Two legacy tests timeout at 30 s in matched before+after runs;
the cause is unassigned. The installed payload remains non-release 0.1.9 — no
T3 Devin dispatch, live availability or published release is implied — and
the repair-3 hardening-2 candidate stays uninstalled pending the delivery
gate.

No Source issuance or prod
delivery is claimed. Follow P0 bugs → P1 optimizations → P2 catalog; qualification
and atomic repair/removal precede effectful activation.

## Proposed next contour

Retained P0 scenarios and observations. The [active task list](#active-task-list) supersedes the order recorded here.

The next proposed increment is one ordinary Agent TASK through the existing
flow on the active unified v1 config: synthesis → prewrite → implementation →
focused validation → tests → delivery proposal, followed by the applicable
delivery owners. This extends the open Task 6 end-to-end criteria and requires
fresh writer admission.

The current P0 sequence is clean-init of a real repository with protected
work/Host and the chosen agents, then one ordinary real Agent task with
evidence — the latter remains the Task 6 extension above. Clean-init
evidence so far: the DA2E… portable synthetic three-product existing-Host
`apply` exited 0 in 171.5 s with archive, preservation and inspect complete
and the release passed
(`.agent/work/agent-p0-bootstrap-20261118/clean-init-existing-host-native-apply-single-20261118/evidence/verification.json`,
sha256 `7c21295d…`); `retire` exited 0 with exact bytes in history and
inspect absent
(`.agent/work/agent-p0-bootstrap-20261118/clean-init-existing-host-retire-20261118/evidence/verification.json`,
sha256 `3c72b96a…`); the actual post-retire configure `plan` exited 1 —
`Existing work or coordination state is not eligible` — on an unchanged
snapshot with no apply
(`.agent/work/agent-p0-bootstrap-20261118/clean-init-post-retire-configure-20261118/evidence/results.json`,
sha256 `75c5867f…`). The missing-Host pristine intent's prior failure stays
retained; the source early refusal with exact cfg digest binding was
independently verified 5/0 at op SHA `84ce…fe7c`, and the isolated old
artifact proof did not run the updated source. Historical 120 s/hook tests
remain open. The revised Windows isolated three-product clean-init
with retained Host passed the exact model-bound plan/apply/refusals/retire on
exe sha256 `5eddaf31…481c`
(`.agent/work/agent-p0-bootstrap-20261118/clean-init-executor-model-runtime-20261118/evidence/results.json`,
`.agent/work/agent-p0-bootstrap-20261118/clean-init-executor-model-native-apply-20261118/evidence/{results.json,retire-results.json}`).
A fresh `post-clean-init-verified-proof-20261118` task then ran end to end on
that fixture: the issued `develop_task` completed a T3 `acpRegistry_devin`
launch requesting `swe-2-flash-medium` with `executedModel` not reported,
changed only `packages/agent/src/readiness-proof.txt` to the exact 15-byte
`state=verified`, passed two Luna validators and the independent exact-byte
test tool (exit 0); runtime classification stayed
`caller_report_consistency`/`test_execution_verified=false`. The native exe
accepted a real `VidaDeliveryProposal/v1` and reached terminal
success/complete at revision 20 with 7 observations, no next actions and a
`DeliveryInstruction/v1` scoped to `isolated-fixture` only
(`.agent/work/agent-p0-bootstrap-20261118/clean-init-executor-native-task-20261118/evidence/{root-verified-issue-delivery.stdout.txt,root-verified-report-delivery.stdout.txt}`,
report sha256 `1757c026…73b42`). The old pre-Host
configure proof and the historical ts test classifier stay scoped.

- P0: the terminal `prepare_delivery` GAP guard is implemented in Source and
  independently verified — the failure regression passed 1/0 and the accepted
  delivery-proposal success check passed 1/0 in this run
  (`.agent/work/agent-p0-bootstrap-20261118/delivery-success-source-proof/`).
  The historical native revision-18 `pending_observation` stays fenced as a
  separate earlier failure, the session-handoff hook timeout remains open,
  and the next P0 is reviewed source integration plus release
  qualification/install before any live clean-init and ordinary Agent task —
  not reissue or a delivery effect. No deployment, live change, commit, push,
  release or Runtime acceptance is claimed.
- P0: trace actual product-source context and TASK identity through admission/result;
  repair only a demonstrated missing seam, without a second tracker or resolver.
- P1, or a demonstrated causal prerequisite: readiness/maps and missing navigation;
  reuse canonical documents, preserve old IDs/providers and fabricate no BR/AC.
- P1: clear operational status, causal recovery and unchanged quality gates.
- P2: scoped Codex/Powers rollout, release-journal closeout and installer recovery.

Missing backlogs does not itself prove a store defect: its existing create owner
can initialize it. Missing new wiki folders do not generally block a task whose
canonical sources already exist. Establish the supported path before adding an
adapter or maturity gate. Graph/GUI/external tracker expansion follows a working
local vertical slice and its own decision.

## Current delivery state

GitHub published v0.1.31 from `a000b3316ebfae0b5b848ffc147b9e8e969c85cb`
after Source assurance and both native builds. The Windows native build step
took 45 s, Linux took 17 s, and external Linux installation passed.
The controller verified all nine public files. The maintained installers
updated Windows in 31.086 s and installed WSL in 24.698 s, including package
download and verification. Both installed commands passed their readiness
checks. The WorkItem, full-model and interrupted-recovery receipts are retained
in `.agent/work/task6-delivery-v031-r119/WORK.md`. User Runtime acceptance
remains open. [Release v0.1.31](https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v0.1.31) ·
[CI run](https://github.com/pomazanbohdan/vida-stack-lite/actions/runs/47620708601)

GitHub published [v0.1.29](https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v0.1.29)
from `1d9ff9337a46de4153382f41c16f45d5ef13c8d0` with nine assets. The first
[CI attempt](https://github.com/pomazanbohdan/vida-stack-lite/actions/runs/47502351499/attempts/1)
passed Linux release assurance and both native builds. Its publisher left a
matching empty draft before the release list returned it. The
[publisher retry](https://github.com/pomazanbohdan/vida-stack-lite/actions/runs/47502351499/attempts/2)
reused both original artifacts and passed publication and external Linux
installation. The Windows producer took 132 s, including 53 s in `native-build`.

The maintained installer updated the effective Windows command to v0.1.29 in
20.436 s. It verified the executable against the published SHA-256
`76e739fca0dcb5ff7ece6c446ecfba6f004380f0457534850ddfba65535893f2`
and recorded completed cleanup. [Publication readback](../../../.agent/work/task6-workitem-counter-20261203/delivery-r54-20261205T090146864Z/publication-verified.json) ·
[Windows receipt](../../../.agent/work/task6-workitem-counter-20261203/delivery-r54-20261205T090146864Z/install-verified.json)

The public Linux installer installed v0.1.29 in an isolated AlmaLinux WSL
profile and matched the published executable digest. `install --check` found
valid prerequisites and embedded Bun 1.4.5. The lifecycle instruction resolved
from an unrelated directory with an empty PATH and no network.
[Installation receipt](../../../.agent/work/task6-wsl-paired-qualification-r100/wsl-native-install.stdout) ·
[Offline checks](../../../.agent/work/task6-wsl-paired-qualification-r100/wsl-native-check.stdout)

The fixed Linux Source assurance profile passed 245 cases with two skips on
the v0.1.31 candidate `c79f9e8b`. On integration Source `216e0339`, six WSL
cases covered paired handoff, recovery, and both ordinary and paired adoption.
The initialized handoff completed in 33.8 s within its 60 s Linux limit.
The v0.1.30 pair owns the pending operation. The GitHub workflow is active.
The repository has no tag creation ruleset for retiring that pair.
[Source assurance](../../../.agent/work/task6-wsl-paired-qualification-r100/wsl-source-assurance-summary.json) ·
[Handoff run](../../../.agent/work/task6-wsl-paired-qualification-r100/wsl-initialized-handoff.log) ·
[Provider readback](../../../.agent/work/task6-wsl-paired-qualification-r100/provider-readback.json)

Current Source `29dd6e35` passed the Linux Source assurance profile with 245
passes and two skips. The local Linux standalone built offline in WSL in
5.071 s. Thirteen native invocations in an isolated profile covered mode help,
initialization, profile apply, receipt-only adoption, exact resume and ordinary
intake. Inspection matched Work, Ledger and Journal in the fixture. It recorded
one unissued action and execution-only ownership. Publication, installation and
attributable Runtime acceptance remain open. The latest provider readback
confirmed the active workflow, legacy switch and lack of a tag ruleset. The
v0.1.30 pending pointer retains the same digest.
[Current native proof](../../../.agent/work/task6-current-native-r108/WORK.md)

The installed [WorkItem CLI](decisions/work-items/identity-and-types.md#локальні-команди-workitem)
inspected the Agent store. The installed command resolved all six lifecycle
instruction paths. [Installed readback](../../../.agent/work/task6-workitem-counter-20261203/delivery-r54-20261205T090146864Z/work-item-live-result.json)
`VIDA-AGENT-BUG-1` covers the release-list delay reproduced in the first
publication attempt. The Source correction passed all 90 publisher tests
and awaits delivery. [WorkItem receipt](../../../.agent/work/task6-workitem-counter-20261203/delivery-r54-20261205T090146864Z/publication-recovery-work-item-relative.stdout) ·
[Publisher checks](../../../.agent/work/task6-workitem-counter-20261203/publisher-list-recovery-r55/publication-suite.stderr)

The installed Windows v0.1.29 executable passed 20 native calls on a freshly
initialized, isolated three-product project with an empty PATH. The WorkItem
checks covered all six public commands, stable IDs and numbering, alias
resolution, parent changes, exact retries, and six expected refusals. Final
inspection found two records and zero pending operations. All processes exited;
the fixture was removed. [Verification](../../../.agent/work/t6-installed-work-item-r59/verification.json)

A separate warm `work-item inspect` diagnostic started `verify-cache` for
13,241 resources and reached the 45 s observation limit. A 110 s diagnostic and
an early-refusal control also stopped without a CLI result. The supervisors
recorded zero active processes after cleanup.
[45 s receipt](../../../.agent/work/t6-installed-work-item-r59/warm-profile.terminal.json) ·
[110 s receipt](../../../.agent/work/t6-resource-warm-r60/windows-warm.terminal.json) ·
[Refusal control](../../../.agent/work/t6-resource-warm-r60/warm-refusal.terminal.json)

The installed Windows v0.1.29 later returned `ready` from `work-item inspect`
in 16.51 s with the default warm cache. Cache verification took 14.16 s.
The store reported one item and zero pending operations. The executable
stayed identical and the process group exited.
[Native receipt](../../../.agent/work/t6-warm-resource-breakdown-r63/native-warm.terminal.json) ·
[Phase log](../../../.agent/work/t6-warm-resource-breakdown-r63/native-warm.stderr)

A fresh Windows v0.1.29 consumer recovered a WorkItem after an index write
failed. An empty directory at the index path caused `needs_reconciliation`
after the record and number were persisted. With the prior index restored,
`resume` published the same UUID and number. Exact retry returned
`already_applied` with the same store hashes. Final inspection found two items
and zero pending operations. All eight CLI process groups terminated.
[Recovery evidence](../../../.agent/work/t6-installed-work-item-recovery-r67/summary.json) ·
[Interrupted journal](../../../.agent/work/t6-installed-work-item-recovery-r67/interrupted-state.json)

The installed Linux v0.1.29 executable passed all six WorkItem commands in an
isolated WSL consumer with an empty PATH and no network. The 22 native calls
covered configuration, identity, parent changes, exact retries and expected
refusals. After an index publication failure, `resume` restored the index for
the same UUID and number. Exact retry preserved the store hashes. Final
inspection found three items and zero pending operations. All CLI process
groups terminated. [Verification](../../../.agent/work/task6-installed-work-item-wsl-r102/summary.json) ·
[Interrupted journal](../../../.agent/work/task6-installed-work-item-wsl-r102/interrupted-state.json)

An isolated Windows v0.1.29 consumer recovered `clean-init` after a file-sharing
violation blocked the legacy YAML archive move. The journal recorded an issued
move. A stale `resume` was refused, and resume with the current hash completed
the initialization with the planned executor model. Exact resume and retire
retries preserved the archive, new configuration, protected Source and terminal
journal. Final inspection reported no pending journal. All ten verified commands
terminated. The separate Source lost-acknowledgement test reached its 120 s
limit with the initializer issued.
[Installed recovery proof](../../../.agent/work/t6-installed-clean-init-r73/WORK.md)

Source commit `1b9f0617` preserves the planned executor model during prepared
initialization recovery. It reuses the checked templates and receipt for the
exact pending operation. The Linux Source case recovered the archive,
initializer and retirement after lost acknowledgements. All 29 assertions
passed in 20.95 s. Seven Windows prepared initialization and binding controls
passed. The full Windows case reached its 120 s limit with initialization
issued. Delivery of the correction and the full Windows case remain open.
[Recovery evidence](../../../.agent/work/t6-init-executor-resume-r74/WORK.md)

Ordinary initialization recovery now validates legacy references against
the missing outputs bound to the exact pending receipt. Source commit
`4f4c855c` restores the generated `AGENTS.md` and documentation policy byte
for byte. Linux passed three ordinary cases and the combined prepared case
with 75 assertions. A Windows Source control passed the missing-output
recovery and archived the exact intent. Unplanned references and unactivated
project configuration still cause refusal. Delivery remains open.
[Recovery proof](../../../.agent/work/t6-ordinary-init-recovery-r75/WORK.md) ·
[Prior refusal](../../../.agent/work/t6-init-executor-resume-r74/linux-ordinary-baseline.stderr)

The installed Windows v0.1.29 ordinary pilot recorded both corrective
validator PASS results at Journal revision 21. The correctness validator
completed before the lease expired. The native readback reports no pending
actions and an expired lease. The same-owner lease recovery refused this
corrective wave. A second inspection reproduced the Work, Ledger, Journal and
ticket bindings. The pilot test, delivery and user Runtime acceptance remain
open. [Pilot evidence](../../../.agent/work/t6-pilot-terminal-result-r86/WORK.md)

The installed `clean-init --help resume` returned `GAP-VIDA-CLI-001`.
Source commit `e94862b2` shares the five mode declarations across parsing and
help. The eight clean-init CLI tests and the 123-invocation help matrix passed.
Delivery of the help correction remains open.

The Windows WorkItem Source group at `51dbed7b` recorded 36 passes and
11 failures after the missing-items case exceeded its test deadline. Six
fixture custody checks passed in a fresh process. The missing-items and
foreign-entry cases now write their synthetic inputs inside owned test
roots. Both passed in one fresh run within their 15 s per-case limits.
Timing qualification for the full group remains open.
[Grouped result](../../../.agent/work/t6-installed-work-item-recovery-r67/source-aggregate-result.json) ·
[Focused result](../../../.agent/work/t6-installed-work-item-recovery-r67/source-fixtures-simplified.stderr)

The instrumented Source verifier completed in 40.23 s on the Windows cache
whose full index matches the installed v0.1.29 executable. It verified 13,241
files and 136,614,597 bytes. Opening files took 23.90 s, ancestor checks took
10.17 s across 161,842 calls, and reading bytes took 0.80 s. Opens account for
one call per file. Each file requires fresh observations of its ancestors.
[Verifier trace](../../../.agent/work/t6-warm-resource-breakdown-r63/profile.stdout) ·
[Process receipt](../../../.agent/work/t6-warm-resource-breakdown-r63/profile.terminal.json)

The installed Windows v0.1.29 reported `prerequisites_valid` from
`install --check` in 0.34 s. Native help exposed a separate compatibility gap.
Root help omitted the package command aliases, and an alias help invocation
returned `GAP-VIDA-CLI-001`. The sealed v0.1.30 candidate at `032814cd`
has the same omission. Source now passes the bin entries captured during
formation to the standalone dispatcher. Alias help and execution use the
same command resolution. The aliased installation check uses the discovery
view and runs in the current dispatcher. The generated Source entry passed
the alias control with an inert archive. Native delivery remains open.
[Installed check](../../../.agent/work/t6-runtime-preflight-r64/install-check.terminal.json) ·
[Alias failure](../../../.agent/work/t6-runtime-preflight-r64/help.stderr) ·
[Generated entry](../../../.agent/work/t6-runtime-preflight-r64/generated-help.terminal.json)

The corrected v0.1.30 Source at `c4337ad8` descends from the sealed candidate.
It passed 27 focused Windows tests and 10 Linux tests. The local pending operation
still binds the two native requests for `032814cd`. The committed successor
route requires an unissued preparation, and the disposition route applies to a
pending SDK operation on the same installed baseline. The issued native pair
requires a release-owner disposition before a fresh formation. The GitHub
readback reported the delivery workflow as `active` and zero visible runs for
`032814cd`. The commit, v0.1.30 tag and release lookups returned HTTP 404.
The replacement needs a verified provider fence against late dispatch and
publication at the pending pointer change and each resume. The pending
pointer and both requests still select `032814cd`.
[Candidate verification](../../../.agent/work/t6-v0130-alias-successor-r65/candidate-source-verified.json) ·
[Predecessor status](../../../.agent/work/t6-v0130-alias-successor-r65/predecessor-readback.json)

Integration commit `721de393` passed local Linux release Source assurance
with 237 passes and two skips across eight files. The Windows pre-push
profile passed 142 cases across five files. Both profiles passed static
checks and closed their owned processes. A fresh provider readback found 230
completed workflow runs, zero for the sealed commit. It found zero v0.1.30 tag
refs, v0.1.30 releases or draft releases. Both local v0.1.30 requests and their
selection remain valid. Replacement requires a supported release-owner
disposition with a provider fence against late dispatch and publication.
[Local assurance and provider readback](../../../.agent/work/t6-source-assurance-r76/WORK.md)
· [Full workflow and release readback](../../../.agent/work/t6-preparation-retry-r77/WORK.md)

The committed preparation retry validates one intent and compares its bytes
again before writing any target. The regression covers byte drift before
writes and the same operation returned by exact retry.
[Retry control](../tests/release-preparation.test.ts)

Source now reads each retained request once during pair intake and once during
each separate recheck. The validation requires both request directories and
exact request bytes. The controls exercise changed bytes, missing and foreign
directories, and recovery of the original request through exact issuance
retry. [Pair controls](../tests/release-retarget-state.test.ts)

In Source, embedded Bun dispatch reads the package manifest and pin once during
selection and once before launch. The maintained test counts 7 → 2 manifest
reads and 5 → 2 pin reads. A changed manifest at the launch boundary blocks the
child. [Toolchain controls](../tests/bun-toolchain.test.ts)

The imported CLI shares its validated manifest with the dispatcher. The import
test reduces manifest reads from three to one and pin reads from two to one.
Partial standalone markers still block dispatch. In a warm Windows Source
fixture, the cache completion message arrived while the child was held for acknowledgement.
[CLI control](../tests/scope-help-parity.test.ts) ·
[Phase receipt](../../../.agent/work/t6-standalone-phase-r61/phase-handshake.json)

Later WorkItem and Host maintenance fixes are verified in local Source and await
their own delivery. [Source evidence](../../../.agent/work/task6-workitem-counter-20261203/WORK.md)
Numeric qualification, the ordinary Task 6 cycle and attributable user Runtime
acceptance remain open.

### Retained v0.1.24 delivery and profile evidence

[Release v0.1.24](https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v0.1.24)
binds Source `085f570426c219f6b5222b943009fc0b5799a8be`. CI attempt 2 passed assurance,
both native builds, publication and external Linux installation. Attempt 1 left
a matching empty draft that was reconciled before retry. The Windows installer
receipt confirms SHA-256 `d97ca04fc9128194766d3255738dbdc93a04e9d3a50e2fbbc2e2d33f3589c59a`,
the effective PATH, complete cleanup and preservation of the YAML during update.
The [merged Agent Source](https://github.com/pomazanbohdan/vida-stack-lite/pull/17)
at `3fc287fa` contained 15 checked files. Windows pre-push passed 123 checks.
Linux assurance passed 219 checks with one skip.

The expired YAML owner was released through CAS. Work advanced from 8 to 9,
Ledger advanced from 256 to 257, and Journal 20 retained its digest. Exact
retry returned the same result. A separate configuration apply bound the
receipt and selected Terra 6.1 `xhigh` for the writer and Devin SWE-2 Flash
Medium for two validators. Exact resume returned `applied` with the same hash.
Local receipts are in `.agent/work/p0-task6-profile-rebind-20261126/`.
[Delivery CI](https://github.com/pomazanbohdan/vida-stack-lite/actions/runs/45796454909/attempts/2)

### Retained v0.1.23 delivery evidence

The v0.1.23 tag resolves to [Source `7a1b67a7`](https://github.com/pomazanbohdan/vida-stack-lite/commit/7a1b67a7eea38cdcc00f842845818c95e81a17fb). [Delivery CI attempt 2](https://github.com/pomazanbohdan/vida-stack-lite/actions/runs/45381773728/attempts/2) completed successfully on that commit. The source-only Babel audit merge landed later. Windows rollback and whole-product qualification remain open.

### Retained v0.1.21 delivery evidence

The earlier delivery published and installed
[v0.1.21](https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v0.1.21),
Source [8a4947a7](https://github.com/pomazanbohdan/vida-stack-lite/commit/8a4947a72ef0e385f8d4e0b661fea9c3a2c73541).
[CI44425055346](https://github.com/pomazanbohdan/vida-stack-lite/actions/runs/44425055346)
completed release assurance and both native producers on producer attempt 1,
then completed publication as attempt 2 after the retained attempt-1 publisher
failure. GET-only readback verified the release, tag, claim, all nine assets,
the successful jobs and the external Linux installation. The earlier 0.1.21
run [44412070386](https://github.com/pomazanbohdan/vida-stack-lite/actions/runs/44412070386)
remains a retained FAIL with `CI Source differs from current request`; it
created no tag or release.

The maintained Windows update installed exe SHA256
`298107c13ec6fe3f5f41df7ced4f9ee7fd80271b4a08be5de193c813757435a2`,
replacing the non-release 0.1.9 exe `d8636d87043f39dfd19d4936dd73b472fe19271aab3c13f65e820d2f363969f5`.
Verification recorded installer SHA256
`f3145ae49175eb15d594ac5b116110d883ea6a8baf7e5ec6e4f531fa790a08f0`, receipt
path addition and `clean-init --help` exit 0; `runtime_accepted` remains
false. The bound local release state remains `awaiting_assurance`.

A real clean-init on the installed 0.1.21 completed operation
`d709ca8e-6989-48e7-97c4-aa6deaad5969` for workspace
`4d47f323554bf4cee65c7071467d48f8ac1cbca50c87c959336df7fbb9008bfe` with
executor `swe-2-flash-medium`. Apply and retire completed under plan binding
`7514dfb2539da1d2d83a44154ff85c9a76b538dc963a0821ce5ac602deb786a5`;
`inspect-retire` reports absent, the resulting initialization receipt keeps
`workspace_binding_status` pending, and the before/after
`HostWorkspaceInspection/v1` snapshots are byte-identical with SHA256
`0e32ab0d40f02e0c9ef0cb2e9f175553d5898f7629af1dde78b29d39e67a7ab3`. This is
platform proof, not Runtime acceptance.

The v0.1.20 release evidence, the replaced non-release 0.1.9 payload proof and
the repair-3 hardening-2 candidate proof are historical. Their retained FAIL
and UNKNOWN records remain unchanged, as do the rejected 0.1.21 run and the
initial publication failure. Broader work-operation, interrupted-recovery,
numeric/full-suite qualification and attributable user Runtime acceptance
remain open.

## Real repository adoption boundary

After fresh delivered qualification, the supported exact owner released three
corrective Source frontiers and two observed-terminal readonly owners. The
completed current Source workflow was disposed through its existing owner.
Together with the earlier 18 dispositions, 24 old/current own leases are released.
Original tester FAIL, readonly UNKNOWN and safety STOP remain unchanged; no old
worker, denied operation, pending report or journal was replayed.

Fresh inspection found zero active leases, tickets and claims. The earlier
0.1.19 apply refusal was reconciled against all five unchanged beforeimages and
an absent pending file. A fresh plan, current consent/CAS and native maintenance
quiescence/exclusive admission then completed configure v3 operation
`config-7947f500ad8551fd1f9880f19c6d1715fcff12156f94f2c79bc095bba2685956`. Public init returned `existing` against the adopted
configuration; this is preserved-output reconciliation, not a data reset.

Active cfg is unified `AgentRuntimeConfig/v1` (version 1) carrying the full approved product model — repository/product prefixes, documents areas, work-item stores, enabled types and hierarchy; the parallel v2 contract was cancelled 2026-11-13 per [runtime-config-single-version](decisions/configuration/runtime-config-single-version.md). Its full model equals the approved input.
The receipt has provenance `adopted_existing`, its cfg digest matches, and the
operation is archived with no pending init file. AGENTS, sidecar and documentation
policy bytes are unchanged. Public history inspection verifies all 48
Work rows, 48 journals and the shared Ledger unchanged after
adoption. Old IDs, providers, history, data and DB layout retain their owners.

Evidence: `.agent/work/runtime-terminal-owner-disposal-20261109-r1/` contains delivery/readback/install observations,
`delivered-host-consumer-result.json`, `delivered-terminal-consumer-result.json`,
exact owner records, `global-quiescence-observation.json`,
`actual-root-result.json` and `history-preserved.json`.
The real cfg and receipt are machine state and are not included in the docs commit.
Technical initialization is complete; attributable user Runtime acceptance is false.

## Completed dependencies and merged queue entries

- Task 1's catalog/product-model Source is an integrated dependency.
  Active configuration adoption belongs to Task 4, not another Task 1.
- Task 2's work-record Source and readonly-frontier repair are delivered in
  [v0.1.9](https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v0.1.9).
  Its original attempt retains its supported suspended disposition, without
  retrospective runtime completion or user acceptance.
- C1/C2/C3 and corrective proof runs belong to Task 3, not separate active
  feature tasks. Their original FAIL/UNKNOWN/NOT_READY remain intact.
  The R13 readonly-prewriter close correction is delivered in `0.1.11`.
- R17 stopped-Source capture and R18 release-readback corrections are Task 3
  delivery prerequisites, now included in published and installed `0.1.12`.
  Their bounded Code and delivery evidence do not establish whole-product
  qualification or Runtime acceptance. They are not new active feature tasks.
- The former governed-installed-runtime-session entry is part of Task 6's
  attributable workflow and acceptance checks. Reuse matching evidence;
  do not register the same scenario twice.

### P0 — Повна тестова й мутаційна кваліфікація install.ts

**P0 · Контур інсталятора кваліфіковано на Source fb6d2ddc.** [Інсталятор](../bin/install.ts) і вибраний тест мають ті самі SHA-256, що й у публічному main і джерелі релізу v0.1.32. [Квитанції](../../../.agent/work/task6-installer-closure-r185/WORK.md) Початкова фокусна діагностика дала 27/33 функцій, 113/186 рядків, 123/210 операторів і 106/218 гілок. [Правила для змінених файлів](../TESTING.md#new-and-modified-files) · [Наявні тести](../tests/install-toolchain.test.ts)

1. Інтегровано перевірену правку, що скорочує читання `package.json` з чотирьох до трьох у Bun, embedded і Node. Хеш інтегрованого файла збігся з квитанцією. У WSL пройшли 19 перевірок і п’ять детермінованих fuzz-сценаріїв.
2. Поточний зріз пройшов 52 тести у WSL. Вимір `64f0809a` підтвердив 193/193 рядків, 212/212 операторів, 33/33 функцій і 172/172 гілок. Максимум entry-CRAP становить 24. Штатна fuzz-команда пройшла 16 тестів, зокрема п’ять сценаріїв інсталятора з 5 000 входів. Для попереднього зрізу збережено 52 проходження Windows.
3. Мутаційний пілот `bun-cli-installer` `aca0a46a` підтвердив 481 `Killed` із 481 (100%). Підсумок `pilot-pass`, без таймаутів і `UNKNOWN`. Source, тести й маніфест звірено з прогоном покриття. [Мутаційний контур](../tooling/mutation-partitions.ts)
4. Початкова база `b549951` містить `bin/install.mjs`. Незалежно звірене зіставлення 14 початкових і 33 поточних функцій внесено до [плану бюджетів](../../../.agent/work/core-runtime-reactivation/crap-budgets.reviewed-partial.v1.json). CC `snapshot` скорочено з 3 до замороженої межі 1. Погоджений файл бюджету опубліковано комітом `96b84a35` і закріплено в `crap-gate.ts`. Свіжий WSL-прогін `a1cc20d8` дав 52/52, повне покриття рядків, операторів, функцій і гілок та 36 рішень бюджету PASS із максимумом CRAP 24. Файловий перегляд звірив із цим зрізом наявні докази 5 000 fuzz-входів і 481/481 мутацій. Докази збережено в кореневому робочому записі `.agent/work/task6-testing-contour-r121/installer-budget-r167-proof.json`. [CRAP-gate](../tooling/crap-gate.ts) · [Правила доказів](../TESTING.md#evidence-and-quality-gates)
5. Нативна серія до оновлення спільного Host підтвердила 481/481 мутацій. Усі 52 базові тести пройшли. Вижилих, незапущених і невизначених мутацій немає. Файловий перегляд звірив доказ із поточним покриттям і 5 000 fuzz-входів. Реєстр зберіг 1 628 попередніх записів і додав чотири результати. На час цього прогону штатна звірка CRAP чекала опублікованого бюджету. Квитанція у кореневому робочому записі `.agent/work/task6-testing-contour-r121/native-installer-r157-proof.json`.
6. Після зміни Host в ізольованому зрізі з підготовленим CRAP-pin пройшли 52 тести, 100% рядків, операторів, функцій і гілок, 36 рішень замороженого CRAP із максимумом 24, 5 000 fuzz-входів `d0ae2e82` та 481/481 мутацій `fc088e7a`. Файловий перегляд повертає 481 підтверджену мутацію. Пробний імпорт зберіг 1 635 історичних записів і додав п’ять результатів у копії. Цей зріз передував активації опублікованого бюджету. Докази у кореневому `.agent/work/task6-testing-contour-r121/installer-final-r159-proof.json`.
7. Після зміни читачів повторено повну нативну вибірку `5b72ec2a`. Підтверджено 481/481 мутацій і 5 000 fuzz-входів `36316e9f` на тих самих байтах інсталятора. Повторно використано точні coverage і CRAP після звірки їхніх входів. Пробний імпорт зберіг 1 635 попередніх записів і додав п’ять результатів. Цей прогін передував активації бюджету `96b84a35`. Докази у кореневому `.agent/work/task6-testing-contour-r121/installer-current-snapshot-r162-proof.json`.
8. На Source fb6d2ddc пройшли 52/52 тести, 193/193 рядки, 212/212 операторів, 33/33 функції та 172/172 гілки. Усі 36 перевірок замороженого CRAP пройшли з максимумом 24. Підтверджено 5 000 fuzz-входів і виявлено 481 із 481 мутацій. Штатний файловий перегляд зв’язав усі чотири квитанції поточного зрізу. [Результат](../../../.agent/work/task6-installer-closure-r185/installer-qualification-evidence.json)

## Remaining work outside the implementation plan

Retained technical-debt evidence. The [active task list](#active-task-list) owns the executable steps.

### Qualify installation recovery and offline resource discovery

Verified v0.1.20 artifact digests (exe sha256 `90739face0…`, installer
`install-windows.ps1` sha256 `f3145ae4…`, manifest/provenance consistent) and
the foreign-cwd first-run resource lookup with Bun/Node absent on PATH passed
on a warm cache only — see
`.agent/work/installer-qualification-v0.1.20-20261117/WORK.md`. A separate
v0.1.20 cold-cache run is observed in `COLD-CACHE-PROOF.md` in the same
directory: Luna's narrow PASS carries a raw subprocess environment snapshot
gap. A v0.1.28 Windows AppContainer run published 27 embedded resources and
then failed when it resolved its executable path. The Source correction
passed cold and warm offline instruction lookup and rejected a same-length
cache change using the verified executable's pinned Bun. See
`.agent/work/task6-windows-native-20261203/WORK.md#offline-windows-resource-discovery`.

The private v0.1.29 Windows x64 executable from `8a9f0661` resolved instructions
on a cold cache and on warm reuse in a zero-capability AppContainer. It used an
empty PATH and an unrelated working directory. A same-length cache change was
refused and preserved. The same executable's `install --check` stopped while
preparing a child Bun process. Source commit `4ec5f915` runs the read-only
check inside the dispatcher and passed in the AppContainer. Repeat that check
on the next qualified Windows executable. The published v0.1.29 Source predates
the fix. The prepared v0.1.30 Source contains it. The receipts are recorded in
`.agent/work/task6-workitem-counter-20261203/WORK.md#qualify-offline-windows-discovery-and-repair-install-check`.

The published Windows v0.1.29 executable from `1d9ff933` resolved the matching
instruction on cold and warm cache in a zero-capability AppContainer. The
fixture confirmed loopback isolation, 27 discovery resources, and refusal
after a same-length byte change. [Native receipt](../../../.agent/work/runtime-win-manifest-r97/offline-appcontainer-hiqzczwr/result.json)

The Windows installer now parses the selected manifest from its
checksum-verified capture. PowerShell 5.1 and 7 passed the substituted-manifest
refusal, local manifest bounds and nine replacement states.
[Source verification](../../../.agent/work/runtime-win-manifest-r97/WORK.md)

The installer now binds PATH ownership to the same receipt bytes used for its
digest. Uninstall checks receipt freshness before modification and verifies
the moved receipt before committing. Parent paths use one metadata lookup per
component. [Receipt verification](../../../.agent/work/runtime-win-rollback-r98/WORK.md)

The Windows rollback correction restores hash-matching originals after a
partial executable or receipt replacement. Source checks on PowerShell 5.1
and 7 verified replacement states and preserved conflicts for reconciliation.

A Windows Job ran the published v0.1.31 installer with isolated
`LocalAppData` and PATH calls. A locked receipt caused a Windows sharing
violation after executable replacement. Readback verified the restored
v0.1.29 EXE and receipt, retained v0.1.31 candidate, and restored fixture
PATH. A second Job completed install, update and uninstall. Both Jobs
recorded zero active processes and the live installation and user PATH
matched their beforeimages. Evidence is in
`.agent/work/runtime-win-rollback-r98/v031-r160-2NtAeA/proof.json`.

The published Windows v0.1.31 executable passed cold and warm
`install --check` inside an AppContainer with zero capabilities and
child process creation disabled. Host loopback connected and the
container's loopback probe was refused. The discovery cache contained
27 files. A one-byte change at the same size caused exit 1 on warm
verification. The Windows Job ended with zero active processes.
[Evidence record](../../../.agent/work/runtime-win-rollback-r98/WORK.md#published-v031-offline-install-check)

Full native qualification still requires the unmodified installer in a
disposable Windows identity with its real user PATH. Preserve ambiguous
effects for reconciliation.

Completion: each claimed recovery/offline path has attributable native evidence.

### Close whole-product development-quality debt

Rebind whole-product coverage, frozen CRAP and mutation qualification to current
Source under the existing policies and budgets. Preserve the distinction between
focused implementation checks and whole-product qualification. Retain the
unwaived Windows file-symlink EPERM and unresolved timeout/closure and SDK-lock
custody until their applicable evidence closes them.

The embedded CLI context, directory refusal and manifest checks use a fixture
independent of the real file-symlink refusal. On a Windows host without the
required privilege, EPERM is attributed to creation of the link in that dedicated
case. [CLI fixture controls](../tests/scope-help-parity.test.ts)

The prepared WSL recovery run passed all 46 read-only dispatch, terminal owner
and completed Source cases.
[Recovery fixture qualification](../../../.agent/work/t6-recovery-fixtures-r79/WORK.md)
The configuration, recovery and repair suites passed 290 cases in WSL.
Public profile planning, approval, apply and resume exercise retained Host
and Journal records, interrupted phases and refusal of changed proof before
effects. Each plan binds the initialization schema digest to its verified
receipt validation. Apply checks the current schema again. Tests of the
retired Source correction writer now exercise the retained transition reader
and public refusal. The reader checks each archived member hash once and
captures current Source independently.
[Profile and retained Source checks](../../../.agent/work/task6-retained-source-r107/WORK.md)

Qualify outstanding Windows filesystem physical races, adversarial scheduling
and native failure/close injection. Establish isolated producer evidence before
increasing test concurrency.

Completion: current reports close the applicable numeric and custody criteria.
These tasks retain their existing gate scope under TESTING and the lifecycle.

## Evidence custody

Historical records, FAIL/UNKNOWN, backups, operation journals and native fixture
roots retain their original bindings and recovery owners. Removing a duplicate
or obsolete queue entry changes documentation only. It does not settle,
supersede, delete or authorize replay of a persisted runtime operation.
Attributable user testing remains required for Runtime acceptance.
