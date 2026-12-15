# Ratchet/baseline інструментарій для oxlint burn-down і differential/mutation safety-net (станом на 2026-12-15)

## 1. oxlint baseline/suppressions після 1.96: чи є нативні прапорці, версії, стабільність

### Takeaway
Так, нативні bulk suppressions в oxlint уже існують і вбудовані щонайменше з 1.64.0 (бінарний пошук по тегах: 1.63.0 — відсутні, 1.64.0 — присутні); актуальна перевірена версія 1.98.0 (2026-12-14) має `--suppress-all` і `--prune-suppressions`, але обидва приховані з `--help` (`hide`), чим і пояснюється локальний факт «немає прапорця в --help». Формат файлу ідентичний ESLint: `oxlint-suppressions.json`, ключ `(відносний шлях, rule ID) → {count}`; власного `--suppressions-location` і `--no-suppressions` у релізах станом на 2026-12-15 ще немає (обидва — відкриті PR).

### Cited Findings
- У `apps/oxlint/src/command/lint.rs` тегу `oxlint_v1.98.0` структура `SuppressionOptions` має `#[bpaf(switch, hide)] pub suppress_all` («Generate suppressions for all current violations») і такий самий `prune_suppressions` («Remove entries for violations that no longer exist») — отже прапорці є в бінарнику, але навмисно не показуються в `--help`/usage — [lint.rs @ oxlint_v1.98.0](https://raw.githubusercontent.com/oxc-project/oxc/oxlint_v1.98.0/apps/oxlint/src/command/lint.rs)
- Бінарний пошук по тегах релізів: `suppress-all` відсутній у 1.60.0 і 1.63.0, присутній у 1.64.0, 1.65.0, 1.67.0–1.70.0, 1.88.0, 1.94.0–1.98.0 (метод: пошук рядка у файлі lint.rs відповідного тегу) — [lint.rs @ oxlint_v1.64.0](https://raw.githubusercontent.com/oxc-project/oxc/oxlint_v1.64.0/apps/oxlint/src/command/lint.rs)
- Реліз oxlint v1.98.0 опубліковано 2026-12-14; його нотатки не містять suppressions як нової фічі (вони давно в коді), натомість серед breaking changes — зміна семантики bare `--no-ignore` — [oxlint v1.98.0 release](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.98.0)
- Реліз oxlint v1.97.0 (2026-12-07) у Features містить лише jsdoc-правила та structured diagnostic codes у napi — suppressions там не додавалися — [oxlint v1.97.0 release](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.97.0)
- Формат файлу в фікстурі `eslint_file_format`: `{"test.js": {"no-console": {"count": 1}}}` — тобто ключовані за файлом+правилом лічильники, без рядків/колонок і без тексту порушення — [oxlint-suppressions.json fixture](https://raw.githubusercontent.com/oxc-project/oxc/oxlint_v1.98.0/apps/oxlint/fixtures/suppression/eslint_file_format/oxlint-suppressions.json)
- Семантика режимів у коді: suppress mode «overwrite counts with runtime values for seen files», prune mode для бачених файлів зберігає `min(static_count, runtime_count)` і видаляє відсутні правила — [suppression/mod.rs @ oxlint_v1.98.0](https://raw.githubusercontent.com/oxc-project/oxc/oxc_linter/src/suppression/mod.rs)
- Issue #28915 (створено 2026-11-06, закрито 2026-11-09) прямо каже, що Expensify/App перейшов з ESLint на oxlint і що seatbelt-ратчет сидить «on top of the bulk suppressions you already shipped» — тобто нативні suppressions були в релізах задовго до листопада 2026 — [oxc#28915](https://github.com/oxc-project/oxc/issues/28915)
- PR #28386 (відкритий, створено 2026-10-29) «linter: allow setting the bulk suppressions file location» існує саме тому, що конфігурованого шляху ще немає — шлях фіксований — [oxc#28386](https://github.com/oxc-project/oxc/pull/28386)
- PR #28576 (відкритий draft, створено 2026-10-31) додає `--no-suppressions` як opt-out для вбудовувачів; у ньому задокументовано поточну поведінку: `--fix` без opt-out імпліцитно прунить baseline, а inline disable-директиви працюють незалежно від suppressions — [oxc#28576](https://github.com/oxc-project/oxc/pull/28576)
- PR #28198 (відкритий, створено 2026-10-27) фіксує баг prune у `--type-aware` режимі: файли, що не розпарсилися, вважалися «чистими», і prune зносив їхні записи; фікс ще не в релізі — [oxc#28198](https://github.com/oxc-project/oxc/pull/28198)
- У дереві 1.98.0 є фікстури suppressions для JS-плагінів (`apps/oxlint/test/fixtures/suppression_js_plugin/…/oxlint-suppressions.json`) та для type-aware/type-check прогонів — [дерево тегів oxlint_v1.98.0 (GitHub API)](https://api.github.com/repos/oxc-project/oxc/git/trees/oxlint_v1.98.0?recursive=1)

### Inferences
- Локальний факт координатора «1.96.0 не має baseline у --help» не суперечить існуванню самих прапорців: `hide` в bpaf прибирає їх з help/usage, але не з парсера. Перевірка на піні мусить запускати сам прапорець (`oxlint --suppress-all` на фікстурі), а не читати `--help`.
- Оскільки формат oxlint = формат ESLint (count per file+rule), запропонований координатором pattern-hash дизайн — це посилення саме тієї слабкості, яку ESLint-спільнота вже зафіксувала як баг count-моделі (див. розділ 4).
- Для кастомних anti-slop JS-плагінів наявність окремої фікстури suppression_js_plugin робить ймовірним, що їхні діагностики теж підпадають під count-suppressions; у межах цього проходу вміст фікстури не читався — див. Gaps.

### Gaps
- Не перевірено поведінку саме пінутого локального бінарника 1.96.0 (у цьому воркспейсі oxlint не встановлений у корені; перевірка вимагає запуску фікстури).
- Не встановлено точну дату релізу 1.64.0 і чи є прапорці задокументованими/stability-guaranteed деінде окрім коду та фікстур (документація oxc.rs у цьому проході не дала розділу про suppressions).
- Вміст фікстури suppression_js_plugin не читався; чи потрапляють діагностики локальних JS-плагінів під `--suppress-all` на піні 1.96.0 — не підтверджено.

## 2. Knip baselines вглиб: формат, --max-issues, узагальнення на довільний lint JSON, rename/move

### Takeaway
Knip лише в 6.55.0 (2026-12-09) отримав власну bulk-suppressions систему — у піні координатора 6.50.0 (2026-12-01) її ще немає. Формат `.knip-suppressions.json`: `file → issueType → symbol → {}` із збереженням довільних полів (`owner`/`until`/`ticket`); семантика множинна за символами, а не лічильна; rename/move ламає ключі (старі стають stale, нові — новими проблемами), що офіційно задокументовано. Модель прямо узагальнюється на власний baseline-скрипт для oxlint, включно з preprocessor-шаблоном для `until`-дедлайнів.

### Cited Findings
- Knip 6.55.0 (2026-12-09) додав «Support bulk suppressions (#1532)»; релізи 6.50.0 (2026-12-01) — 6.54.0 такого не містять — [Knip releases (GitHub API)](https://api.github.com/repos/webpro-nl/knip/releases?per_page=25); [PR #1532](https://github.com/webpro-nl/knip/pull/1532)
- Файл `.knip-suppressions.json` описано як baseline, що «snapshots usage issues so you can focus on new issues, or burn down the existing ones» — [Knip Bulk Suppressions](https://knip.dev/features/bulk-suppressions)
- Формат: `{"version": 1, "suppressions": {"src/utils/helpers.ts": {"exports": {"formatDate": {}, "parseQuery": {"ticket": "ABC-123"}}}}}`; ключі відсортовані, один елемент на рядок — [Knip Bulk Suppressions — Suppressions file](https://knip.dev/features/bulk-suppressions)
- Невідомі Knip поля записів зберігаються крізь `--suppress-all` і `--prune-suppressions` («Knip attaches no meaning to them»), а офіційний приклад preprocessor-а вилучає записи з простроченим `until` назад у звіт, роблячи прогін фейльним — [Knip Bulk Suppressions — Custom fields](https://knip.dev/features/bulk-suppressions)
- Прапорці: `--suppress-all`, `--prune-suppressions`, `--check-suppressions` («Report suppressions that no longer apply and exit with an error code. Useful in CI»), `--no-suppressions`, `--suppressions-location` (дефолти `.knip-suppressions.json` / `.production.json` / `.strict.json`); пишуть файл лише `--suppress-all` і `--prune-suppressions` — [Knip CLI Reference — Suppressions](https://knip.dev/reference/cli)
- `--max-issues` — «Maximum number of issues before non-zero exit code. Default: 0» (це окремий, грубіший ратчет за загальною кількістю, а не per-file baseline) — [Knip CLI Reference — Output](https://knip.dev/reference/cli)
- Про rename/move дослівно: «Entries are keyed by file path. Moving or renaming a file makes its issues appear new and its old entries stale. Edit the paths to keep annotations, or rerun `--suppress-all`.» Записи файлів, яких більше не існує, пруняться завжди — [Knip Bulk Suppressions — Managing suppressions](https://knip.dev/features/bulk-suppressions)
- Prune («A prune only removes what the run analyzed») під scope-прапорцями не чіпає записи поза скоупом — [Knip Bulk Suppressions — Managing suppressions](https://knip.dev/features/bulk-suppressions)
- JSON-репортер несе розбиття `suppressed` поруч із `issues` — «the easiest way to track how much is left per file, per issue type or per workspace» — [Knip Bulk Suppressions — Editors and agents](https://knip.dev/features/bulk-suppressions)
- Для CI рекомендовано `knip --check-suppressions` і окремий гайд «Reject new suppressions in CI» проти прихованого `--suppress-all` у PR — [Knip Bulk Suppressions — CI](https://knip.dev/features/bulk-suppressions)

### Inferences
- Узагальнення на oxlint: структура `file → rule → patternKey → {owner, until}` є прямою копією Knip-моделі, а класний прийом із офіційним preprocessor-шаблоном (переміщення прострочених записів у живий звіт) закриває вимогу owner/until без зовнішніх сервісів. Ключова відмінність від Knip: у Knip ключ — символ (множина, дублікати одного символу в одному файлі зливаються), у запропонованому дизайні — хеш нормалізованого патерну з multiset-семантикою; Knip-схема саме тому не ловить same-count swap у межах одного символу (вивід за аналогією з ESLint#21226, розділ 4).
- `--max-issues` у Knip — це найпростіший можливий ратчет (один ліміт на весь репозиторій); для 6401 знахідок у ~250 файлах він не дає per-file burn-down видимості, на відміну від JSON-репортера з `suppressed` розбиттям.

### Gaps
- Не перевірено, чи зберігає Knip 6.50.0 (пін) хоч якусь форму baseline через `--max-issues` у конфігу; документи вказують, що suppressions з'явилися тільки в 6.55.0.
- Не досліджено внутрішній код порівняння Knip (чи справді дублікати одного символу колапсять) — висновок про set-семантику зроблено з формату файлу, а не з коду.

## 3. Delta-lint CI: fail only on new findings (reviewdog, danger.js, diff-скрипти, хуки)

### Takeaway
Reviewdog фільтрує діагностики за diff (за замовчуванням — лише додані рядки; `-filter-mode=file|nofilter` розширює), тож працює без baseline, але пропускає нове порушення на незміненому рядку зміненого файлу. Danger.js — PR-CI шар повідомлень поверх уже згенерованих результатів. Для pattern-hash baseline жоден із них не є заміна: оптимальна зв'язка — власний baseline-чек (детермінований, count/hash за всім деревом) як гейт + reviewdog лише для PR-коментарів.

### Cited Findings
- Reviewdog: «posts them as a comment if findings are in the diff of patches to review» і підтримує локальний прогін «to filter the output of lint tools by diff», наприклад `golint ./... | reviewdog -f=golint -diff="git diff FETCH_HEAD"` — [reviewdog README](https://github.com/reviewdog/reviewdog)
- Reviewdog приймає довільні формати через errorformat (`%f:%l:%c: %m`), checkstyle, SARIF 2.1.0 і власні RDFormat (rdjson/rdjsonl) — [reviewdog README — Input Format](https://github.com/reviewdog/reviewdog)
- Для знахідки в зміненому файлі на незміненому рядку SARIF-секція README прямо каже: потрібен `-filter-mode=file`, дефолтний `added` її відкидає, а `-filter-mode=nofilter` вимикає diff-фільтрацію — [reviewdog README — SARIF](https://github.com/reviewdog/reviewdog)
- Danger.js «runs during your CI process» і «leaving messages inside your PRs based on rules that you create with JavaScript or TypeScript»; Dangerfile — типізований DSL у TypeScript — [Danger.js home](https://danger.systems/js/); [About the Dangerfile](https://danger.systems/js/guides/the_dangerfile.html)
- Oxlint у коді нативного бінаря має OutputFormat як мінімум Default/Json/Agent (тести парсера формату) — machines-readable JSON придатний і для reviewdog-ів конвертера, і для власного baseline-скрипта — [lint.rs @ oxlint_v1.98.0](https://raw.githubusercontent.com/oxc-project/oxc/oxlint_v1.98.0/apps/oxlint/src/command/lint.rs)

### Inferences
- Diff-фільтрація (reviewdog) і baseline (hash/count) відповідають на різні питання: diff — «чи торкнувся PR цього рядка», baseline — «чи існувала ця проблема до PR взагалі». Нове порушення того самого правила на старому рядку зміненого файлу diff-підхід пропустить, hash-baseline — ні; натомість масовий rename файлів diff пробачає автоматично, а hash-baseline вимагає міграції ключів.
- Pre-commit/pre-push як канал доставки baseline-чека в цьому проході джерелами не покрито; для 6401 знахідок повний прогін oxlint дешевший за будь-який із розглянутих CI-шарів, тож хук доцільний лише як тонкий wrapper над тим самим JSON-потоком (вивід, не цитата).

### Gaps
- Семантика `fail()`/`warn()` у Danger DSL із першоджерела в цьому проході не витягнута (сторінка Dangerfile не містила фрагмента з викликом); не підтверджено exit-code поведінку.
- Pre-commit/pre-push екосистеми (husky, lefthook, simple-git-hooks) джерелами не досліджені.
- Наявність готового reviewdog errorformat саме під `oxlint --format=unix` не перевірялась (потрібен список `-list` установленого reviewdog).

## 4. Prior art для ключів suppression: ESLint internals, pattern-hash пастки, seatbelt

### Takeaway
І ESLint, і oxlint, і Knip ключують baseline за (файл, правило) або (файл, тип, символ) без рядків; для ESLint count-модель уже офіційно визнана сліпою до same-count swap (fix+регресія в одному бакеті невидимі), що є найсильнішим аргументом за pattern-hash multiset саме для anti-slop правил, чиї повідомлення містять ідентифікатори. Expensify seatbelt — робочий продакшн-приклад count-ратчета поверх oxlint із bot-tightening на main.

### Cited Findings
- ESLint документація: `--suppress-all`/`--suppress-rule` створюють `eslint-suppressions.json`, який «contains the list of rules that have been suppressed» і має комітитися в репозиторій; `--suppressions-location` міняє шлях — [ESLint Bulk Suppressions](https://eslint.org/docs/latest/use/suppressions)
- Внутрішній тип ESLint: `Record<string, Record<string, { count: number }>>` (file → rule → count), дефолтне ім'я файлу `eslint-suppressions.json` — [suppressions-service.js (ESLint main)](https://raw.githubusercontent.com/eslint/eslint/main/lib/services/suppressions-service.js)
- ESLint applySuppressions: якщо violations ≤ recorded count — усі повідомлення правила в файлі глушаться; якщо > — повідомляються всі; окремого матчингу конкретних порушень немає — [suppressions-service.js (ESLint main)](https://raw.githubusercontent.com/eslint/eslint/main/lib/services/suppressions-service.js)
- Відкритий баг ESLint#21226 (v10.9.1, створено 2026-08-14): «eslint-suppressions.json records a count per (file, rule), not per specific violation» — реальний fix плюс нова регресія того самого правила в тому самому файлі лишають count незмінним, і ні звичайний прогін, ні `--prune-suppressions` цього не бачать; контрольні експерименти в issue підтверджують, що механізм в іншому працює — [eslint#21226](https://github.com/eslint/eslint/issues/21226)
- ESLint: застосування suppressions доступне з Node API (`applySuppressions`, `suppressionsLocation`), але створення та прунінг — тільки через CLI; при `--fix` фікси пригніченого правила у файлі не застосовуються — [ESLint Bulk Suppressions](https://eslint.org/docs/latest/use/suppressions)
- Expensify/App seatbelt (власне твердження команди в issue, не незалежна перевірка): baseline `oxlint.seatbelt.tsv` з count per file+rule; count unchanged → pass, down → pass і бот комітить нижчий count уже на main, up → fail скрізь, збільшення через `SEATBELT_INCREASE=<rule>` — [oxc#28915](https://github.com/oxc-project/oxc/issues/28915)
- Реалізація seatbelt: TypeScript post-processor поверх oxlint-виводу (`scripts/lint/processors/Seatbelt.ts`), TSV-рядки як `[filename, ruleID, maxErrors]` JSON-значення з коментарями — [Seatbelt.ts (Expensify/App main)](https://raw.githubusercontent.com/Expensify/App/main/scripts/lint/processors/Seatbelt.ts)

### Inferences
- Пастки хеш-ключа, яких не має count-модель, але які треба свідомо обрати: (1) нормалізація літералів/ідентифікаторів у повідомленні — якщо лишати їх як є, перейменування змінної в порушенні ламає ключ і дає false «нове»; якщо затирати — два різні порушення одного правила з різними ідентифікаторами можуть злипнутися в один ключ. (2) Кользії хешу при коротких хешах; повний SHA-256 знімає питання практично. (3) Переміщення коду між файлами = старий ключ stale + новий ключ new (та сама поведінка, що в Knip).
- Для anti-slop правил, чиї повідомлення вбудовують ідентифікатори/шляхи, pattern-hash із multiset-семантикою строго сильніший за count ESLint/oxlint (закриває #21226), але вимагає дисципліни нормалізації, якої count-модель не потребує; seatbelt-приклад показує, що count-модель операційно простіша (TSV, бот на main), ціною сліпоти до swap-ів.

### Gaps
- typescript-eslint suppression-region / eslint-interactive першоджерелами в цьому проході не досліджені.
- Точна версія ESLint, що додала CLI bulk suppressions, не встановлена: тіла релізів 9.19.0–9.35.0 і 10.0.0 (2026-02-06) suppressions не згадують, але API-підтримка смерджена PR #20565 (закрито 2026-03-16), а issue #21226 посилається на v10.9.1 — [eslint#20565](https://github.com/eslint/eslint/pull/20565); [eslint#21226](https://github.com/eslint/eslint/issues/21226)

## 5. fast-check 4.x для differential-тестування валідаторів

### Takeaway
`fc.jsonValue()` (від 2.20.0, тож доступний у піні 4.11.0) — готовий арбітрарій JSON-подібних значень включно з можливим `-0` (бо `JSON.parse` його зберігає); числа всередині генеруються через `fc.double({noDefaultInfinity: true, noNaN: true})`, тобто без NaN/Infinity — для differential-тестів валідаторів це одночасно плюс (реалістичні вхідні дані) і пастка (NaN-кейси треба додавати окремими арбітраріями вручну).

### Cited Findings
- `jsonValue`: «For any JSON compliant values… As `JSON.parse` preserves `-0`, `jsonValue` can also have `-0` as a value. `jsonValue` must be seen as: any value that could have been built by doing a `JSON.parse`» — [jsonValue.ts (fast-check repo)](https://raw.githubusercontent.com/dubzzz/fast-check/main/packages/fast-check/src/arbitrary/jsonValue.ts)
- Констрейнти JSON-чисел: `double({ noDefaultInfinity: true, noNaN: true })` — [JsonConstraintsBuilder.ts (fast-check repo)](https://raw.githubusercontent.com/dubzzz/fast-check/main/packages/fast-check/src/arbitrary/_internals/helpers/JsonConstraintsBuilder.ts)
- `fc.double()` за дефолтом може генерувати NaN та ±Infinity; опції `noNaN` і `noDefaultInfinity` існують від 2.8.0 і прибирають їх відповідно — [double.ts (fast-check repo)](https://raw.githubusercontent.com/dubzzz/fast-check/main/packages/fast-check/src/arbitrary/double.ts)
- Сайт fast-check подає документацію 5.x як preview-документацію з посиланням на стабільну документацію 4.x окремим піддоменом v4.fast-check.dev, тобто пін 4.11.0 — попередня стабільна лінія — [fast-check docs](https://fast-check.dev/docs/configuration/)

### Inferences
- Для differential-тесту «старий валідатор vs новий валідатор» на JSON-подібних входах `fc.jsonValue()` + `fc.record`/`fc.dictionary` поверх нього дають shrinking із коробки; `-0` у генерації означає, що порівняння результатів через `===`/JSON-рядки розійдуться там, де Bun/Jest `toEqual` може мовчати — у тестах треба явно фіксувати семантику рівності (Object.is vs ===), інакше differential мовчки пропустить розбіжності саме на `-0`/`NaN`.
- NaN треба подавати окремим арбітрарієм (`fc.double()` без `noNaN`), бо JSON-шляхи NaN ніколи не згенерують; інакше guard-функції, що відсіюють NaN, лишаються без differential-покриття.

### Gaps
- Ергономіка snapshot/shrinker саме у 4.x (на відміну від main/5.x коду, звідки взяті цитати арбітраріїв) першоджерелом 4.x у цьому проході не підтверджена; шляхи v4-документації дали 404 на здогаданих URL.
- Продуктивність fast-check на guard-функціях (runs/sec, дефолтні numRuns=100) джерелами не виміряна.
- `fc.mixedValue()`/`fc.anything()` у поточному main-репозиторії за вкладеними шляхами не знайдені (404 на mixedValue.ts) — їхнє існування в 4.11.0 у цьому проході не підтверджено.

## 6. Stryker JS incremental mode і (не)підтримка Bun test runner

### Takeaway
Офіційного Bun runner у Stryker немає: ані пакета `@stryker-mutator/bun-runner` (npm 404), ані сторінки в документації серед офіційних раннерів (cucumber/jasmine/jest/karma/mocha/tap/vitest). Існують лише сторонні пакети (vendor claim). Натомість incremental mode вбудований із Stryker 6.2: прапорець `--incremental`, файл `reports/stryker-incremental.json`, перевикористання статусу мутантів за умови незмінності тестів-вбивців.

### Cited Findings
- Incremental: «Available since Stryker 6.2… When running in --incremental mode, StrykerJS will track the changes you make to your code and tests and only runs mutation testing on the changed code» — [Stryker Incremental docs](https://stryker-mutator.io/docs/stryker-js/incremental/)
- Умови перевикористання: killed-мутант перевикористовується, якщо тест-вбивця існує і не змінився; не-killed — якщо його не накриває новий тест і тести не змінювалися; зіставлення — git-подібний diff коду й тестів — [Stryker Incremental docs](https://stryker-mutator.io/docs/stryker-js/incremental/)
- Конфігурація: `incremental` boolean default false, CLI `--incremental`, конфіг `"incremental": true`; `incrementalFile` default `reports/stryker-incremental.json` — [Stryker Configuration](https://stryker-mutator.io/docs/stryker-js/configuration/)
- Конфіг також попереджає: incremental потребує per-test coverage analysis на початковому прогоні («needs per test coverage analysis») — [Stryker Configuration](https://stryker-mutator.io/docs/stryker-js/configuration/)
- Sitemap документації містить сторінки раннерів cucumber/jasmine/jest/karma/mocha/tap/vitest — Bun там відсутній — [stryker-mutator.io sitemap](https://stryker-mutator.io/sitemap.xml)
- npm registry: `@stryker-mutator/bun-runner` і `@stryker-mutator/bun-test-runner` повертають 404; офіційний `@stryker-mutator/vitest-runner` існує, latest 10.1.1 (2026-10-23); ядро `@stryker-mutator/core` 10.1.1 (2026-10-23) — [npm registry search](https://registry.npmjs.org/-/v1/search?text=stryker%20bun&size=15)
- Сторонній (VENDOR CLAIM, не офіційний Stryker): `@hughescr/stryker-bun-runner` 1.8.3 (2026-12-01) описує себе як «Stryker mutation testing test runner plugin for Bun (bun test), with per-test coverage»; ще один сторонній — `stryker-mutator-bun-runner` 0.4.0 (2025-07-07) — [npm registry search](https://registry.npmjs.org/-/v1/search?text=stryker%20bun&size=15)

### Inferences
- Для Bun test-репозиторію практичних варіантів рівно три: сторонній bun-runner (ризик підтримки на ньому), віде вітки на vitest-runner (зміна тестової інфраструктури), або запуск Stryker через jest-runner-adapter поверх сумісних тестів — жоден із сторонніх варіантів не має офіційної підтримки, тож будь-яке твердження про per-test coverage у них — vendor claim, а не документація Stryker.
- Incremental із `reports/stryker-incremental.json` кешується тривіально в CI (артефакт між прогонами), але валідність кешу залежить від незмінності тестів-вбивців — тобто нічний full-run проти incremental у PR недооцінених мутацій не заміняє.

### Gaps
- Конкретні імена мутатор-операторів для guards (conditional/arithmetic/boolean) із першоджерела не витягнуті: сторінка мутаторів за здогаданим URL дала 404, конфіг-сторінка імен операторів не містить.
- Вартість прогону на цільових сьютах (мутантів на файл, час) джерелами не виміряна; README стороннього bun-runner на npm порожній.
- Підтримка Bun саме в `@hughescr/stryker-bun-runner` 1.8.3 не верифікувалась запуском.

## 7. Автоматизація prune: регенерація baseline і фейл на stale-записах

### Takeaway
Усі три системи (ESLint, oxlint, Knip) мають однаковий контракт: звичайний прогін лише читає baseline і звітує про stale/unused записи (exit ≠ 0 у ESLint; у Knip для цього є `--check-suppressions`), а пише файл тільки явний prune/suppress-all. Найзріліша CI-історія — у Knip (`--check-suppressions` + гайд проти нових suppressions у PR); у oxlint відсутній `--check-suppressions` еквівалент, тож stale-перевірка робиться або exit-кодом за «unused suppressions», або власним скриптом.

### Cited Findings
- ESLint: після фіксів звичайний прогін падає з «There are suppressions left that do not occur anymore. Consider re-running… with `--prune-suppressions`», а `--pass-on-unpruned-suppressions` вимикає цей фейл без прунінгу — [ESLint Bulk Suppressions](https://eslint.org/docs/latest/use/suppressions)
- ESLint prune у коді: для частково використаних бакетів зменшує count на кількість невикористаних, для повністю — видаляє правило, а записи видалених файлів прибирає перевіркою існування на диску — [suppressions-service.js (ESLint main)](https://raw.githubusercontent.com/eslint/eslint/main/lib/services/suppressions-service.js)
- Knip `--check-suppressions`: «Report suppressions that no longer apply and exit with an error code. Useful in CI to ensure the file is up-to-date. Writes nothing» — [Knip CLI Reference — Suppressions](https://knip.dev/reference/cli)
- Knip: «Only `--suppress-all` and `--prune-suppressions` write to the suppressions file… A regular `knip` run only reads the file» — [Knip Bulk Suppressions — Managing](https://knip.dev/features/bulk-suppressions)
- oxlint prune-семантика в коді: для бачених файлів лишає `min(static, runtime)` counts і видаляє відсутні правила; suppress mode перезаписує counts бачених файлів рантайм-значеннями — [suppression/mod.rs @ oxlint_v1.98.0](https://raw.githubusercontent.com/oxc-project/oxc/oxlint_v1.98.0/crates/oxc_linter/src/suppression/mod.rs)
- oxlint PR #28576 документує поточну взаємодію з `--fix`: без opt-out `--fix` «implies pruning», тож baseline може мінятися від фікс-прогонів без явного прапорця — [oxc#28576](https://github.com/oxc-project/oxc/pull/28576)
- Expensify seatbelt (твердження команди): на main CI бот комітить знижені count-и після мерджу («Bot commits the lower count»), тобто prune на main автоматизований ботом, а не вимогою до PR — [oxc#28915](https://github.com/oxc-project/oxc/issues/28915)

### Inferences
- Рекомендована схема (вивід із трьох моделей): PR-CI = check без запису (Knip `--check-suppressions` патерн; для oxlint — власний скрипт, що порівнює baseline із поточним JSON і падає на stale та на нових хешах), локально або нічним джобом — prune-генерація. Expensify-модель «бот затягує на main» знімає конфлікти в одному файлі baseline у багатьох паралельних PR, але для pattern-hash JSON із owner/until полями бот-tightening суперечить ручному полю `until` — там prune має лишитися в тому самому коміті, що і фікс (як і закладено в дизайні координатора).
- Scheduled nightly prune-check має сенс лише як детектор дрейфу (хтось пофіксив порушення без prune і CI пропустив); він нічого не лікує сам по собі.

### Gaps
- Чи має oxlint 1.98 exit-код помилки саме за unused suppressions (як ESLint) — із коду suppression/mod.rs у цьому проході не витягнуто; згадки `HasUnprunedSuppressions` у коді є, але поведінка exit code не підтверджена.
- Не досліджено готові nightly-шаблони (GitHub Actions schedule) у жодній із трьох систем — окрім seatbelt-бота Expensify.
