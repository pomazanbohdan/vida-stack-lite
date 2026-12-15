# Практичні codemod-інструменти для bulk-фіксу lint-знахідок (Bun + TypeScript + oxlint + oxfmt), станом на 2026

Координаторські факти, на які спираюся без повторної перевірки: oxlint 1.96.0, правило `require-readable-spacing` має робочий autofixer, `no-runtime-typeof` і `no-unknown-parameters` — ні; baseline-флага в oxlint немає; форматтер — oxfmt; цілі: 3520 typeof-guards, 1576 unknown-параметрів, 813 `Record<string, unknown>`; тексти помилок мають лишатися побайтово ідентичними.

## ast-grep (@ast-grep/cli) на практиці: встановлення, YAML-правила для typeof-guard → predicate-helper, коментарі/форматування під oxfmt, dry-run/test, ідемпотентність, готові паки правил

### Takeaway
ast-grep — найживіший і найпростіший перший інструмент для синтаксичних хвиль (typeof-guards): готовий бінарник, декларативні YAML-правила з `fix`, вбудований `test`/`scan --update-all`, але він суто синтаксичний (без типів), тому predicate-helper-и — лише заміна виклику, а не типобезпечне звуження, і додавання імпортів хелпера одним правилом не робиться.

### Cited Findings
- npm-пакет `@ast-grep/cli`: остання версія 0.51.4, `engines.node >= 20.0.0`, `postinstall: node postinstall.js`, бінарники `sg`/`ast-grep`, єдина runtime-залежність `detect-libc` — тобто це нативний бінарник, що ставиться постінстал-скриптом, а не чистий JS — [npm registry @ast-grep/cli latest](https://registry.npmjs.org/@ast-grep%2fcli/latest)
- Релізи дуже часті й свіжі: 0.51.4 вийшов 12 Dec (2026), 0.51.3 — 16 Nov, 0.51.0 — 15 Oct; у 0.51.x виправляли атомарність запису npm-бінарників (`replace npm binaries atomically in postinstall`) і «preserve files when update-all writes fail» — [ast-grep releases](https://github.com/ast-grep/ast-grep/releases)
- Репозиторій активний: pushed_at 2026-12-14, 17 096 зірок, не заархівований — [GitHub API ast-grep/ast-grep](https://api.github.com/repos/ast-grep/ast-grep)
- Встановлення задокументовано через npm (`npm i @ast-grep/cli -g`), cargo, homebrew; для pnpm треба вручну схвалити postinstall (`pnpm approve-builds`) — [ast-grep Quick Start](https://ast-grep.github.io/guide/quick-start.html)
- Rewrite двома способами: прапор `--rewrite` у `ast-grep run -p '...' --rewrite '...' -l ts`, або ключ `fix:` у YAML-правилі з подальшим `ast-grep scan -r rule.yml path` і `--update-all`/`-U` для неінтерактивного застосування; метазмінні `$X` у pattern переносяться у `fix` як capture-групи — [ast-grep Rewrite Code](https://ast-grep.github.io/guide/rewrite-code.html)
- Конкретний шаблон для нашої цілі (синтаксично): `pattern: typeof $X === 'string'` / `fix: isString($X)`; аналогічно для `number|boolean|object|function|symbol|bigint|undefined`, плюс розширені форми `typeof $X !== 'undefined'`. Це пряме застосування задокументованої семантики `fix`-рядка — [ast-grep Fix reference](https://ast-grep.github.io/reference/yaml/fix.html)
- `fix` може бути об’єктом `FixConfig { template, expandStart, expandEnd }` — розширювати діапазон заміни за межі вузла (напр., з’їсти кому при видаленні пари в об’єкті); одне правило замінює лише один цільовий вузол — [ast-grep Fix reference](https://ast-grep.github.io/reference/yaml/fix.html); [ast-grep Rewrite Code](https://ast-grep.github.io/guide/rewrite-code.html)
- Rewrite чутливий до відступів: рівень відступу метазмінної у `fix` зберігається у результаті відносно позиції у вихідному коді, тому багаторядкові шаблони можуть «повзти» — [ast-grep Rewrite Code](https://ast-grep.github.io/guide/rewrite-code.html)
- AST-порівняння вбудоване у сам інструмент: автор прямо застерігає, що ast-grep «does not have deep semantic information», не підтримує type information, control/data flow, taint analysis — [ast-grep Tool Comparison](https://ast-grep.github.io/advanced/tool-comparison.html) *(мітка: думка/дисклеймер автора проєкту)*
- Тестовий харнес: `sgconfig.yml` із `ruleDirs` і `testConfigs: [{ testDir: rule-tests }]`, тест-файл `<id>-test.yml` із списками `valid`/`invalid`, запуск `ast-grep test` (з `--skip-snapshot-tests` під час розробки, `--update-all`/`-U` для генерації снапшотів, `--interactive` для вибору) — [ast-grep Test Your Rule](https://ast-grep.github.io/guide/test-rule.html)
- З 0.51.2 `ast-grep test` падає (не мовчки проходить), якщо `id` не збігається із завантаженим правилом або жоден кейс не запустився, включно з порожнім `--filter` — [ast-grep Test Your Rule](https://ast-grep.github.io/guide/test-rule.html); [ast-grep releases 0.51.2](https://github.com/ast-grep/ast-grep/releases)
- Снапшот-тести фіксують текст, спан і стиль діагностики правила, а не сам `fix`-результат — [ast-grep Test Your Rule](https://ast-grep.github.io/guide/test-rule.html)
- Каталог прикладів TypeScript/TSX існує, але це поодинокі правила (import-розширення, міграція XState v4→v5 тощо), а не готовий пак «ban typeof/unknown» — [ast-grep TypeScript catalog](https://ast-grep.github.io/catalog/typescript/)
- Сторонній пошук (`api.github.com/search/repositories?q=ast-grep+rules+typescript`) знайшов лише 8 репозиторіїв, напр. `danielo515/effect-ast-grep-rules` (правила під Effect v3) — тобто готових універсальних паків під наші анти-slop цілі публічно не видно — [GitHub API search](https://api.github.com/search/repositories?q=ast-grep+rules+typescript)
- Codemod (codemod.com) у себе на сайті рекламує «Structural code search powered by ast-grep» і безкоштовні open-source Codemod MCP/skills — [Codemod homepage](https://codemod.com/) *(мітка: маркетингове твердження вендора)*
- Коментарі: у релізах 0.45.x було `fix: match root metavariables against comments` (0.45.1) і `use is_extra instead of comment heuristic` — коментарі є «extras» дерева tree-sitter і потребують окремої уваги при заміні цілих вузлів — [ast-grep releases](https://github.com/ast-grep/ast-grep/releases)

### Inferences
- Схема хвилі для typeof: окреме YAML-правило на кожен примітивний тип (`string`, `number`, `boolean`, `object`, `function`, `undefined`, `symbol`, `bigint`), `fix: isX($ARG)`, попередній `scan` у dry-run (без `-U` ast-grep показує лише diff), потім `scan -r rule.yml --update-all`, далі прогін oxfmt по змінених файлах — бо `fix` вставляє текст як є, без претієрного форматування, а oxfmt зніме розбіжності відступів/переносів.
- Вставлення імпорту хелпера (`import { isString } from ...`) одним `fix` не вирішується: правило замінює один вузол; потрібен або окремий прохід (ts-morph `fixMissingImports`/організація імпортів, або jscodeshift), або мульти-вузлові `rewriter`-правила ast-grep — це окрема складність хвилі, яку треба планувати явно.
- Ідемпотентність штатно не тестується: `ast-grep test` перевіряє `valid`/`invalid` і снапшоти діагностики, а не що повторний прогін `fix` дає нуль змін. Практична перевірка: прогнати хвилю двічі і вимагати порожній `git diff` після другого прогону; плюс кейс `isString(x)` не має потрапляти під `pattern`, тож для простих предикатів ідемпотентність гарантується самою конструкцією патерн≠фікс.
- Коментарі всередині замінюваного виразу (`typeof /*c*/ x === 'string'`) і трейлінг-коментарі на тому самому рядку — головний ризик «тихого» видалення; мітигація: прогін oxfmt не рятує коментарі, тож перед хвилею варто прогнати ast-grep без `-U` і рев’юити diff на файлах із коментарями в around typeof.
- Для `Record<string, unknown>` (813 сайтів) ast-grep слабший: патерн синтаксичний, але вибір замінного типу (`Record<string, JsonValue>`? конкретний інтерфейс?) — семантичне рішення на сайт, автоматизується хіба що механічна заміна рядка типу.

### Gaps
- Не знайшов публічного готового пака правил саме під «typeof-guard → predicate» чи «ban unknown» — каталог і GitHub-пошук дали лише поодинокі приклади; твердження «пак існує» нічим не підтверджене.
- Не перевіряв емпірично, як ast-grep поводиться з коментарями всередині `typeof x === 'string'` саме у версії 0.51.4 на нашому коді — потрібен пілот на кількох файлах.
- Документація не дає гарантій щодо збереження форматування під зовнішнім форматтером (oxfmt): `fix`-текст вставляється дослівно, тож стратегія «codemod → oxfmt» є інференсом, а не задокументованою поведінкою.

## ts-morph: версія/активність 2025–2026, type-aware трансформації, save()/атомарність, продуктивність на ~600 файлів, project references

### Takeaway
ts-morph живий і синхронізований із TypeScript (28.0.0 під TS 6.0, квітень 2026), це єдиний із розглянутих інструментів із повноцінним TypeChecker; для наших хвиль він потрібен там, де треба звуження типів/імпорти/перевірку діагностики до запису, а не для масової механічної заміни патернів.

### Cited Findings
- Остання версія 28.0.0, реліз 12 Apr (2026): `feat(BREAKING): TypeScript 6.0`, плюс новий standalone `printStructure` — [ts-morph releases](https://github.com/dsherret/ts-morph/releases)
- Ланцюжок релізів щільний: 27.0.0 (07 Sep, TypeScript 5.9), 26.0.0 (19 May, TypeScript 5.8), 25.0.1 (05 Feb, TS 5.7.3), 24.0.0 (TS 5.6), 23.0.0 (TS 5.5) — тобто кожен мінор = новий TS — [ts-morph releases](https://github.com/dsherret/ts-morph/releases)
- npm `latest` = 28.0.0, залежності лише `@ts-morph/common ~0.29.0` і `code-block-writer ^13.0.3`, бінарника немає (бібліотека) — [npm registry ts-morph latest](https://registry.npmjs.org/ts-morph/latest)
- Призначення: «wraps the TypeScript compiler API», встановлення `npm install --save-dev ts-morph`, є JSR-версія для Deno (`@ts-morph/ts-morph`, з 23.0.0) — [ts-morph homepage](https://ts-morph.com/); [ts-morph releases 23.0.0](https://github.com/dsherret/ts-morph/releases)
- Створення проєкту: `new Project({ tsConfigFilePath })` автоматично підвантажує всі файли з tsconfig; прапорець `skipAddingFilesFromTsConfig: true` від’єднує це; можна перевизначати `compilerOptions`, є кастомний resolution host і `libFolderPath` — [ts-morph Setup](https://ts-morph.com/setup/)
- Збереження: усі маніпуляції лежать у пам’яті, на диск потрапляють лише після `await project.save()`; документація прямо каже, що це рекомендовано саме щоб при помилці посередині файли не лишилися наполовину зміненими; є й негайні аналоги (`sourceFile.save()`, `deleteImmediately()` тощо) — [ts-morph Manipulation](https://ts-morph.com/manipulation/)
- Заміна вузла текстом: `node.replaceWithText(newText)` замінює діапазон `getStart(true)..getEnd()`; старий вузол після цього «забувається» і треба ренавігувати — [ts-morph Manipulation](https://ts-morph.com/manipulation/)
- Готові code fixes: `SourceFile#organizeImports()`, `#fixMissingImports()`, `#fixUnusedIdentifiers()` — [ts-morph Manipulation](https://ts-morph.com/manipulation/)
- Новина TypeScript 5.5 (inferred type predicates): checker виводить предикат, якщо функція без явного return type, має один `return`, не мутує параметр і повертає boolean-вираз, прив’язаний до refinement параметра; приклад буквально `const isNumber = (x: unknown) => typeof x === 'number'` отримує тип `(x: unknown) => x is number` — [TypeScript 5.5 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-5.html)
- У 27.0.0 додано `TypeChecker#getAwaitedType` і вдосконалено globing (`tinyglobby`) — [ts-morph releases 27.0.0](https://github.com/dsherret/ts-morph/releases)
- Дрібний факт із 27.0.1/27.0.2: у 26.0.0 зламалася браузерна підтримка через відсутні `browser`-поля, пофіксили окремими патчами — ілюструє, що пакет уважно супроводжується, але й що релізи TS-мажорів мають регресії — [ts-morph releases](https://github.com/dsherret/ts-morph/releases)

### Inferences
- Для предикатів-хелперів infer-предикат TS 5.5+ означає: писати анотацію `x is string` вручну не обов’язково, якщо тіло — чистий `typeof`-вираз. Це ламається, якщо хелпер складніший (комбіновані перевірки, ранні return-и) — тоді потрібна явна анотація в місці визначення хелпера, але не в місцях виклику.
- Типовий патерн хвилі на ts-morph: `new Project({ tsConfigFilePath })` → знайти `BinaryExpression` із `typeof` → `replaceWithText('isString(...)')` → `project.getPreEmitDiagnostics()` (або пофайлово) → лише якщо немає нових діагностик, `project.save()`. Діагностика-до-запису — головна перевага над ast-grep.
- Атомарність `save()` — не транзакція файлової системи, а «все або нічого в пам’яті»: якщо впаде генератор після частини маніпуляцій, але до `save()`, диск чистий. Частковий запис кількох файлів при збої живого диска не гарантується — для хвиль це означає: писати на чистому дереві і тримати `git stash`/гілку.
- Project references: документація показує один `tsConfigFilePath`; кілька конфігів/референсів вимагають або обходу `skipAddingFilesFromTsConfig` і ручного `addSourceFilesAtPaths`, або кількох `Project`. Для монорепи з solution-style tsconfig це треба перевіряти пілотом — документація цього кейсу прямо не описує (див. Gaps).
- Продуктивність: ts-morph тягне повний компіляторний `Program` із checker-ом; на ~600 файлів це очікувано секунди–десятки секунд на старт (парсинг + біндінг), далі дешево. Це інференс із архітектури, не виміряний бенчмарк — офіційної цифри в документації не знайдено.

### Gaps
- Не знайшов в офіційній документації явного опису поведінки з `tsconfig` project references (`"references"` у solution-tsconfig) — потрібен емпіричний пілот на нашій конфігурації.
- Сторінка Performance(ts-morph.com/manipulation/#performance) у фетчі повернула той самий загальний текст без окремого розділу з цифрами — підтверджених бенчмарків для ~600 файлів немає.
- Не перевірено, як ts-morph 28.x поводиться саме під Bun-runtime (див. розділ про Bun).

## jscodeshift / recast у 2025–2026: статус супроводу, коли виграє в ast-grep (збереження форматування), підтримка TS-синтаксису

### Takeaway
jscodeshift не мертвий (активні релізи включно з 17.4.1 у грудні 2026), але живе у «maintenance mode»: релізи — переважно бампи recast і дрібні фікси парсерів; його унікальна сила — recast-збереження оригінального форматування неторкнутих частин файлу, що для oxfmt-дерева цінно; слабкість — pinned старі Babel-плагіни (7.24.x) і відсутність type-aware аналізу.

### Cited Findings
- Останній реліз на GitHub-сторінці — v17.3.0 (24 Mar, 2026), зміст: «Bumps recast to allow parsing of TypeScript type arguments on tagged template literals»; v17.2.0 (20 Mar) — бамп recast для фікса подвійних дужок у JSX; v17.1.2 (10 Jan) — async transformers у test utils — [jscodeshift releases](https://github.com/meta/jscodeshift/releases)
- На npm `latest` уже 17.4.1, дата публікації 2026-12-07 — тобто npm попереду GitHub-релізів, активність триває — [npm registry jscodeshift](https://registry.npmjs.org/jscodeshift)
- Залежності 17.4.1: `recast ^0.23.11`, `@babel/core/@babel/parser/@babel/preset-typescript` усіх версії `^7.24.7` (лінійка квітня 2024), `engines.node >= 16` — [npm registry jscodeshift latest](https://registry.npmjs.org/jscodeshift/latest)
- Призначення self-described: toolkit для codemod-ів по багатьох файлах, обгортка навколо recast, який «tries to preserve the style of original code as much as possible» — [jscodeshift README](https://github.com/facebook/jscodeshift)
- CLI: `jscodeshift -t transform.js --parser=babel|babylon|flow|ts|tsx --extensions=ts,tsx --dry --print -p`, мультипроцесовий runner (`-c N` воркерів, `--run-in-band`), `--gitignore`, `--ignore-pattern`, `--fail-on-error`; transform — модуль `module.exports = (fileInfo, api, options) => string | undefined`, парсер задається експортом `module.exports.parser = 'ts' | 'tsx'`; з v0.6.1 трансформи можна писати у TypeScript — [jscodeshift README](https://github.com/facebook/jscodeshift)
- `toSource({ quote: 'single', lineTerminator: '\r\n' })` — опції recast для друку змінених вузлів; неторкнутий код друкується з оригінального тексту — [jscodeshift README](https://github.com/facebook/jscodeshift)
- Тести: утиліти `defineTest` / `defineInlineTest` / `defineSnapshotTest` під Jest із фікстурами `__testfixtures__/*.input.*` / `*.output.*`; `defineInlineTest` приймає `{ parser: 'tsx' }` — [jscodeshift README](https://github.com/facebook/jscodeshift)
- У 17.0.0 (06 Aug 2024) перейшли з 0.x на мажорну схему, додали колекції для імпортів (пошук/вставка), `importAttributes`, `decoratorAutoAccessors`, вичистили застарілі залежності — [jscodeshift releases 17.0.0](https://github.com/meta/jscodeshift/releases)
- Репозиторій meta/jscodeshift, 10.1k зірок, 119 відкритих issues, 43 PR — [jscodeshift repo](https://github.com/facebook/jscodeshift)

### Inferences
- Коли jscodeshift виграє в ast-grep саме у нас: якщо хвиля чіпає фрагменти всередині великих файлів, де збереження коментарів/відступів/нестандартних переносів неторкнутого коду критичне, а прогін oxfmt після ast-grep небажаний (напр., щоб не роздувати diff). Recast перевикористовує оригінальний текст незмінених вузлів.
- Коли програє: складні мульти-файлові імпортні хвилі і «знайти всі X» без ручного traversal-коду — ast-grep декларативніший; парсерний стек на Babel 7.24.x відстає від синтаксичних новинок (у релізах це видно: фікси приходять через бампи recast із запізненням).
- Тест-харнес прив’язаний до Jest (`defineTest`); у Bun-проєкті це означає або Jest як dev-залежність лише для тестів трансформів, або писати тести вручну через `applyTransform`. Ast-grep test і ts-morph (без тест-фреймворку) тут легші.

### Gaps
- Не знайшов прямої заяви мейнтейнерів про maintenance-mode чи роадмап; висновок про «повільний супровід» — інференс із складу релізів (бампи recast), а не цитата.
- Точний склад змін у 17.4.1 не перевіряв (npm-сторінка/CHANGELOG не фетчилися окремо) — є розбіжність між GitHub-релізами (17.3.0 останній) і npm (17.4.1), обидва факти наводжу як є.
- Стан recast як окремого репозиторію (benjamn/recast) у цьому дослідженні не перевіряв — бачу лише версію, яку тягне jscodeshift.

## Новіші ентри 2025–2026: oxc-transform codemods, Codemod.com, GritQL, Backstage codemod, typescript-eslint fixer-и

### Takeaway
Ніша «Enterprise codemod як платформа» (Codemod.com) і «ESLint-fixers як текстові заміни» живі, але жоден новий ентри не дає готового рішення під наші три хвилі: або це вендорна платформа-агент (Codemod), або точкові fixer-и в typescript-eslint, придатні хіба що як референс; GritQL і @backstage/codemod публічно майже неперевіряємі.

### Cited Findings
- Codemod.com позиціонує себе як «enterprise code migration» платформу: «Structural code search powered by ast-grep», клієнтські історії (Zapier i18n, 5 Dec 2025), «3M+ codemod runs» — [Codemod homepage](https://codemod.com/) *(мітка: вендорський маркетинг, не незалежна перевірка)*
- Той самий сайт: «Free, open source Codemod MCP and skills» (блог-пост 9 Apr 2026) — тобто відкритий контур існує саме як MCP/агентні скіли поверх ast-grep, а не як локальний CLI-кодек — [Codemod homepage](https://codemod.com/) *(мітка: твердження вендора)*
- ast-grep офіційно посилається на Codemod Studio (`app.codemod.com/studio`) у підвалі документації — [ast-grep docs](https://ast-grep.github.io/guide/quick-start.html)
- typescript-eslint `no-restricted-types` (v8.76.0 у фетчі) має 🔧 auto-fix і 💡 suggestions; конфіг: `types: { OldType: { message, fixWith?: string, suggest?: string[] } }` — `fixWith` робить текстову заміну при `--fix`, `suggest` — лише підказку в редакторі; явний коментар у доках: «autofixers can be applied automatically - so you need to be careful with this option» — [typescript-eslint no-restricted-types](https://typescript-eslint.io/rules/no-restricted-types/)
- GritQL у офіційному порівнянні ast-grep описаний як «used as linter plugins in Biome»; вердикт автора ast-grep: «generally more powerful», але «harder to learn a multi-paradigm DSL» — [ast-grep Tool Comparison](https://ast-grep.github.io/advanced/tool-comparison.html) *(мітка: порівняння від конкурента, упереджене за визначенням)*
- Перевірка існування: `www.gritql.com` не резолвиться (ENOTFOUND у цьому середовищі), а `api.github.com/repos/gritql/grit` повернув 404 — [GitHub API gritql/grit](https://api.github.com/repos/gritql/grit); це не доводить смерті проєкту (можлива міграція хостингу/неймінгу), але публічний слід зараз слабкий.
- Пакет `@backstage/codemod` на npm registry не існує: `dependencies`/версії відсутні, статус 404 — [npm registry @backstage/codemod](https://registry.npmjs.org/@backstage%2fcodemod/latest)
- Ймовірні сторінки документації Backstage про codemod (`backstage.io/docs/getting-started/codemod/`, `/docs/full/staging/codemod/`) повертають 404 — [Backstage docs 404](https://backstage.io/docs/getting-started/codemod/)
- oxc-стек у 2026 розширився type-aware лінтером на двох бекендах (`tsgolint` на Go TS 7.0 і `tsrs` — Rust-порт TS 7.1), але це лінтер, а не codemod-фреймворк; окремого публічного «oxc-transform codemod kit» у фетчених джерелах не знайдено — [Oxc linter overview](https://oxc.rs/docs/guide/usage/linter.html)

### Inferences
- Codemod.com релевантний лише як зовнішня платформа/агентна оркестрація під enterprise-масштаби; для локального репозиторія на ~600 файлів цінність дає хіба що їхній MCP-шар (доступ до ast-grep пошуку з агента), але це швидше зручність, ніж новий механізм трансформацій, і залежить від вендора.
- `fixWith`-патерн typescript-eslint підтверджує загальну стратегію: текстові заміни типових імен допустимі, але автори самі попереджають про ризик автоматичного застосування — звідси наша дисципліна «dry-run → рев’ю diff → добірка діагностики» обов’язкова і для oxlint JS-плагінів нижче.
- Для `Record<string, unknown>` fixer на кшталт `fixWith: "Record<string, JsonValue>"` механічно можливий (і в typescript-eslint, і в oxlint JS-плагіні), але семантично небезпечний без перевірки кожного сайта — автоматична хвиля тут має бути лише з type-checker гейтом (ts-morph), а не сліпою заміною.

### Gaps
- Не знайшов авторитетного джерела про поточний статус GritQL (останній реліз/коміти) — DNS і GitHub-API дали негативний результат, але цього недостатньо для висновку «проєкт мертвий»; звіт має трактувати GritQL як неперевірений.
- Не знайдено робочого публічного пакета/документації `@backstage/codemod` (npm 404, docs 404 за перевіреними шляхами) — можливо, інструмент існує під іншим іменем усередині Backstage CLI, але без джерела стверджувати не буду.
- «Codemod.com agents» детально не досліджував (ціни, self-host, точний набір MCP-тулів) — лише головну сторінку; твердження вендора про 3M+ запусків не верифіковано незалежно.
- like-ts fixer та інші дрібні «fixer-only» пакети з переліку завдання окремо не перевіряв — у фетчених джерелах не трапилися.

## oxlint: чи можуть кастомні JS-плагіни шипити fixers/suggestions у 1.96, зрілість API

### Takeaway
Так: JS-плагіни oxlint уже вміють `fix` і `suggest` (ESLint v9+ API майже повністю), `--fix`/`--fix-suggestions`/`--fix-dangerously` застосовують їх, є `RuleTester`; але API офіційно в alpha, а type-aware правила в JS-плагінах не підтримуються — це вирішує «синтаксичні хвилі можна шипити плагіном, типові — ні».

### Cited Findings
- JS-плагіни: «currently in alpha, and remain under active development», API сумісний із ESLint v9+, «Almost the entirety of ESLint's plugin API is now implemented» — [Oxc JS Plugins](https://oxc.rs/docs/guide/usage/linter/js-plugins.html)
- У списку підтримуваних API для JS-плагінів явно вказано: AST traversal, `context.sourceCode.getText/getTokens`, scope analysis, і окремо — «Fixes» і «Language server (IDE) support + suggestions (in-editor diagnostics and quick-fixes)» — [Oxc JS Plugins](https://oxc.rs/docs/guide/usage/linter/js-plugins.html)
- Не підтримується (ще): кастомні формати файлів/парсери і «Lint rules that rely on TypeScript type-awareness» — [Oxc JS Plugins](https://oxc.rs/docs/guide/usage/linter/js-plugins.html)
- Підключення: `jsPlugins: ["./path/to/my-plugin.js", "eslint-plugin-foo"]` у `.oxlintrc.json` або `defineConfig({ jsPlugins: [...] })` в `oxlint.config.ts`; шляхи резолвляться від config-файлу; є аліаси плагінів (`{ name, specifier }`) — [Oxc JS Plugins](https://oxc.rs/docs/guide/usage/linter/js-plugins.html)
- Мінімальний плагін: звичайний ESLint-стиль `create(context) { return { ClassDeclaration(node) { context.report({ message, node }) } } }`, експорт `{ meta: { name }, rules: {...} }` як default — [Oxc Writing JS Plugins](https://oxc.rs/docs/guide/usage/linter/writing-js-plugins.html)
- Альтернативний швидший API: `import { eslintCompatPlugin } from "@oxlint/plugins"`, `createOnce` замість `create`, хуки `before()`/`after()`; `eslintCompatPlugin` додає `create`, тож той самий плагін працює і в ESLint, і в oxlint; `@oxlint/plugins` при публікації — runtime-залежність — [Oxc Writing JS Plugins](https://oxc.rs/docs/guide/usage/linter/writing-js-plugins.html)
- `before()` може повернути `false`, щоб пропустити файл; попередження: `before` НЕ гарантовано викликається для кожного файлу (Rust-сторона може скіпнути файл без цікавих вузлів), для гарантованого запуску — візитор `Program` — [Oxc Writing JS Plugins](https://oxc.rs/docs/guide/usage/linter/writing-js-plugins.html)
- Тестування правил: `RuleTester` із `oxlint/plugins-dev` (за ESLint-шаблоном), `RuleTester.describe/it` биндяться на Vitest/Jest; приклади `valid`/`invalid` із `errors: [{ messageId, line, column }]` — [Oxc Writing JS Plugins](https://oxc.rs/docs/guide/usage/linter/writing-js-plugins.html)
- Автоматоматичні фікси: `oxlint --fix` (safe), `--fix-suggestions` (можуть міняти поведінку), `--fix-dangerously` (агресивні), комбінуються (`--fix --fix-suggestions`); у редакторах фікси показуються як code actions; «JS Plugins that provide fixers or suggestions can also be applied by Oxlint» — [Oxc Automatic fixes](https://oxc.rs/docs/guide/usage/linter/automatic-fixes.html)
- Фікси працюють і з type-aware лінтом на рівні застосунку (`oxlint --type-aware --fix`), але це про вбудовані правила, а не про JS-плагіни (див. непідтримку type-awareness вище) — [Oxc Automatic fixes](https://oxc.rs/docs/guide/usage/linter/automatic-fixes.html)
- Відомі конформність-протестовані ESLint-плагіни включають cypress, mocha, playwright, react-hooks, regexp, sonarjs, storybook, @stylistic, testing-library, e18e — [Oxc JS Plugins](https://oxc.rs/docs/guide/usage/linter/js-plugins.html)
- У версії на сайті oxlint фігурує як >885 правил, JS-плагіни позначені статус (**alpha**) — [Oxc linter overview](https://oxc.rs/docs/guide/usage/linter.html)

### Inferences
- Для spacing-подібних хвиль немає потреби в зовнішньому кодекові, якщо правило вже вміє `fix`: як довів координатор для `require-readable-spacing`, вбудований fixer існує. Для нових синтаксичних правил (напр. «typeof без хелпера») власний JS-плагін із `fix: fixer.replaceText(node, 'isString(x)')` — найкоротший шлях: той самий діагностичний контур, `--fix`/`--fix-suggestions` із вибірковістю за ризиком, `RuleTester` для юніт-тестів.
- Межа застосовності: `no-unknown-parameters` і звуження `Record<string, unknown>` — типові задачі; JS-плагін їх не потягне через відсутнє type-awareness, тож там або ts-morph, або зовнішній кодек + oxlint як детектор.
- `suggest` замість `fix` для typeof-хвилі — розумний проміжний режим: `--fix-suggestions` застосовує лише рецензовані підказки, але на 3520 сайтів ручне рев’ю кожної недоречне; натомість safe-`fix` для простих патернів + ручне рев’ю вибірки, або один комбінований прогін із подальшим `git diff` рев’ю.
- Alpha-статус означає ризик змін API між мінорами oxlint; пін 1.96.0 це знімає, але при апгрейді плагін треба ретестити конформністю (`RuleTester`-набір у репозиторії).

### Gaps
- Документація не розкладає по версіях, у якому саме релізі `fix`/`suggest` для JS-плагінів стали застосовними через CLI (лише поточний стан) — припущення «у 1.96.0 уже працює» спирається на відсутність застережень і загальний alpha-опис, не на релізну нотку саме 1.96.
- Не перевіряв емпірично CLI-поведінку `--fix` для JS-плагіна саме у 1.96.0 (конфлікти правок, перезапуск по файлу до 10 разів як у ESLint, порядок застосування) — потрібен пілот на локальному плагіні.
- Не знайшов офіційної заяви про повноту API саме на 96-у релізі (напр., snapshot «% API coverage») — формулювання «almost entirety» є поточним описом сайту.

## Bun-специфіка: тертя node-based codemod CLI під Bun та Node-fallback

### Takeaway
Жорсткого блокера немає, але робоча гігієна така: нативні бінарники (ast-grep CLI) запускати як є; JS-CLI (jscodeshift із shebang `node`) і бібліотеки (ts-morph) запускати під Node як fallback, а не через `bun run`, поки пілот не доведе зворотне; Bun сам себе позиціонує як drop-in Node-сумісний, проте сумісність — рівень API, а не бінарних скриптів із postinstall-семантикою.

### Cited Findings
- `@ast-grep/cli` 0.51.4: postinstall-скрипт ставить платформенний бінарник, `engines.node >= 20` — пакет є Node-обгорткою навколо Rust-бінарника — [npm registry @ast-grep/cli latest](https://registry.npmjs.org/@ast-grep%2fcli/latest)
- jscodeshift 17.4.1: `bin: { jscodeshift: "bin/jscodeshift.js" }`, `engines.node >= 16`, у коді runner-воркери (`-c` процесів) — тобто JS-процеси на Node-модулях, не нативний бінарник — [npm registry jscodeshift latest](https://registry.npmjs.org/jscodeshift/latest); [jscodeshift README](https://github.com/facebook/jscodeshift)
- ts-morph 28.0.0: бібліотека без бінарника, залежності `@ts-morph/common` і `code-block-writer` — чистий JS поверх TS compiler API — [npm registry ts-morph latest](https://registry.npmjs.org/ts-morph/latest)
- Bun заявляє сумісність рівня Node.js v26 API і формулювання «If a package works in Node.js but doesn't work in Bun, we consider it a bug in Bun» — [Bun Node.js Compatibility](https://bun.sh/docs/runtime/nodejs-compat) *(мітка: твердження вендора)*
- У тій самій документації є застереження саме релевантні для CLI: `node:console` у Bun пише напряму в fd, тому заміна `process.stdout.write` не перехоплює вивід; `node:fs` — 98% Node test suite; `node:http` на Windows має обмеження (`listen({ fd })` не підтримується) — [Bun Node.js Compatibility](https://bun.sh/docs/runtime/nodejs-compat)

### Inferences
- ast-grep: проблема не в рантаймі, а в інсталяції. Postinstall-скрипти — відоме джерело тертя і в pnpm (`pnpm approve-builds` офіційно вказаний у доках ast-grep); під Bun інсталяція (`bun add -d @ast-grep/cli`) може не виконати postinstall за замовчуванням у деяких конфігураціях, і тоді бінарника не буде. Запускати сам бінарник — без питань у будь-якому рантаймі, включно з доставкою через `bunx @ast-grep/cli` або глобальний `sg`.
- jscodeshift: його воркер-модель (дочірні процеси) і Jest-залежні тест-утиліти — найімовірніше джерело дивностей саме під `bun run`. Практична рекомендація: `node node_modules/.bin/jscodeshift ...` або `npx jscodeshift`, тримаючи Bun лише пакетним менеджером.
- ts-morph: чистий JS, запускається і під Bun, і під Node; різниці очікувати хіба що в stack traces діагностик. Для скриптів-хвиль тримати Node як основний рантайм дешевше, ніж розслідувати крайові випадки Bun.
- Загальна конвенція для хвиль: пакетний менеджер — Bun (як у проєкті зараз), виконання кодеків — Node LTS (fallback), сам ast-grep бінарник — як є. Це знімає цілий клас «працює в CI, не працює локально» питань.

### Gaps
- Не знайшов у Bun-доках прямої згадки про виконання lifecycle/postinstall-скриптів саме для `@ast-grep/cli` — гіпотеза про відсутність бінарника при `bun add` потребує емпіричної перевірки на нашій машині.
- Не перевіряв, чи є у Bun обмеження саме на child_process-spawning jscodeshift-воркерів у нашій версії Bun — потрібен однофайловий пілот.
- Порівняння продуктивності codemod-ів під Bun vs Node у джерелах відсутнє — будь-які заяви про швидкість були б спекуляцією.
