# Альтернативи JS API для TypeScript 7: AST-інструменти (census і codemod), станом на 2026-12-15

Короткий підсумок: головна несподіванка цього дослідження — твердження «у TS 7 немає JS API» вірне лише для головного entry point (`typescript` без підшляхів). Пакет `typescript@7.0.2` відвантажує `typescript/unstable/*` (sync/async API, AST, factory, scanner), а `typescript@7.1.0-beta` (20 жовт. 2026) / `7.1.1-rc` (4 груд. 2026) прибирає префікс `unstable/` і змінює форму API (`createProgram`/`createSnapshot`). Стабільного (latest) релізу 7.1 станом на 15 груд. 2026 ще немає. Для негайної роботи найнадійніший шлях — split-brain на TS 6.0.x (офіційно рекомендований Microsoft), для суто синтаксичних задач — `oxc-parser` (уже транзитивно в дереві, локально працює під Bun), для семантичних — лише checker-шляхи (TS 6.x classic / ts-morph 28 з бандленим TS 6.0.2, або експериментальний TS 7.1 native за prior art typescript-eslint). Деталі й докази — нижче.

## Питання 1: Статус JS API у TypeScript 7 / native port у 2026 році — що відвантажено, що анонсовано, що саме експортує native-preview

### Takeaway

У `typescript@7.0.2` (stable, latest на 2026-12-15) є відвантажені, але явно нестабільні підшляхи `typescript/unstable/sync|async|ast|...`; Microsoft офіційно каже, що 7.0 «does not ship with an API», а новий (і інший) API очікується в 7.1. У 7.1 beta/rc API вже існує без префікса `unstable/` і в іншій формі, але 7.1 ще не stable: на 15 груд. 2026 `latest` досі `7.0.2`.

### Cited Findings

- `typescript@7.0.2` опубліковано 2026-07-08; dist-tag `latest` станом на 2026-12-15 досі `7.0.2`, `beta` = `7.1.0-beta`, `rc` = `7.1.1-rc`, `next` = `7.2.0-dev.20261215.1` — [npm registry typescript](https://registry.npmjs.org/typescript).
- Маніфест `typescript@7.0.2`: головний експорт `.` → `./lib/version.cjs` (лише version, що збігається з локальним фактом координатора), АЛЕ також `./unstable/sync` → `./dist/api/sync/api.js`, `./unstable/async`, `./unstable/ast`, `./unstable/ast/is`, `./unstable/ast/factory`, `./unstable/ast/scanner`, `./unstable/ast/visitor`, `./unstable/ast/clone`, `./unstable/ast/utils`, `./unstable/fs`, `./unstable/proto` — [npm registry typescript@7.0.2](https://registry.npmjs.org/typescript/7.0.2); локально підтверджено у встановленому пакеті [packages/agent/node_modules/typescript/package.json](C:/project/vida-agent/packages/agent/node_modules/typescript/package.json).
- Анонс TS 7.0 (2026-07-08) прямо каже: «While TypeScript 7.0 is here, it does not ship with an API. We expect TypeScript 7.1 to ship with a new (and different) API» і рекомендує side-by-side із TS 6.0 для утиліт на кшталт typescript-eslint — [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/). Тобто `unstable/*` у 7.0.2 існує фізично, але вендор його стабільним API не називає.
- Форма `unstable/sync` у 7.0.2 (локальні `.d.ts` у встановленому пакеті): класи `API` (`parseConfigFile`, `updateSnapshot(params) → Snapshot`, `close`), `Snapshot` (`getProjects()`, `getDefaultProjectForFile`), `Project` (`program`, `checker`, `emitter`, `compilerOptions`, `rootFiles`), `Program` (`getSourceFile`, `getSourceFileNames`, `getSemanticDiagnostics`, `getSyntacticDiagnostics`, `getBindDiagnostics`, ...), `Checker` (`getTypeAtLocation`, `getSymbolAtLocation`, `getTypePredicateOfSignature`, `typeToString`, `isTypeAssignableTo`, ...), `Emitter.printNode`, `NodeHandle` (`resolve(project)`, `definition`, `references`), `Symbol`, `Signature` — [dist/api/sync/api.d.ts у встановленому typescript@7.0.2](C:/project/vida-agent/packages/agent/node_modules/typescript/dist/api/sync/api.d.ts). AST-рівень: `typescript/unstable/ast` експортує `SyntaxKind`, `ScriptTarget` тощо, `typescript/unstable/ast/is` — повний набір гардів включно з `isBinaryExpression` — [dist/ast/index.d.ts](C:/project/vida-agent/packages/agent/node_modules/typescript/dist/ast/index.d.ts), [dist/ast/is.d.ts](C:/project/vida-agent/packages/agent/node_modules/typescript/dist/ast/is.d.ts).
- Локальна проба на цьому хості (Bun 1.4.5, Windows x64, 2026-12-15): імпорт `typescript/dist/api/sync/api.js` працює, `new API()` конструюється, `parseConfigFile(packages/agent/tsconfig.json)` повертає `{fileNames, options}`, `updateSnapshot({openProjects: [tsconfig]})` дав 1 проєкт, 132 root files, 1654 source files (~321 мс на snapshot; діагностику в пробі не встигли дочитати через рекурсію власного обходу в пробному коді). `isBinaryExpression` з `unstable/ast/is` — функція, `SyntaxKind.BinaryExpression = 227`, `ScriptTarget.ESNext = 99`. Це проба саме `unstable/*` у 7.0.2, не головного entry point — локальний факт, джерело: встановлений пакет `packages/agent/node_modules/typescript@7.0.2`.
- Анонс TS 7.1 Beta (реліз GitHub `v7.1-beta` опубліковано 2026-10-20; npm `7.1.0-beta`) описує API як набір entry point без `unstable/`: `typescript/sync`, `typescript/async`, `typescript/fs`, `typescript/ast`, `typescript/ast/is`, `typescript/ast/factory`; приклад у блозі використовує `api.parseCommandLine(...)`, `api.createProgram(fileNames, options)`, `using program = ...` — [Announcing TypeScript 7.1 Beta](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-beta/), [GitHub release v7.1-beta](https://github.com/microsoft/TypeScript/releases/tag/v7.1-beta).
- TS 7.1 RC: GitHub-реліз `v7.1-rc` (TypeScript 7.1.1 RC) опубліковано 2026-12-04; у RC додано експериментальний `typescript/wasm` entry point і «improved functionality in the API» відносно beta — [Announcing TypeScript 7.1 RC](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-rc/), [GitHub release v7.1-rc](https://github.com/microsoft/TypeScript/releases/tag/v7.1-rc). Маніфест `7.1.1-rc` і `7.2.0-dev.20261215.1`: експорти `./sync`, `./async`, `./ast`, `./ast/is`, `./wasm`, `./fs`, `./path`, `./proto`, `./vscode` — без `unstable/`, тобто форма API дрейфує між 7.0.2-unstable і 7.1 — [npm registry typescript](https://registry.npmjs.org/typescript).
- `@typescript/native-preview`: latest = `7.0.0-dev.20260707.2` (2026-07-07), тобто пакет заморожено за день до релізу 7.0.2; його `exports` ідентичні `unstable/*` у `typescript@7.0.2`, опис: «Preview CLI and JS API for the native TypeScript compiler port» — [npm registry @typescript/native-preview@7.0.0-dev.20260707.2](https://registry.npmjs.org/@typescript/native-preview/7.0.0-dev.20260707.2). Блог 7.0 каже, що nightly 7.x надалі йдуть під стандартним пакетом `typescript@next`, а не native-preview — [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/).
- Репозиторій `microsoft/typescript-go` закрито як staging: README каже «This Repo Is Closed... will be permanently archived in September 2026», розробка перенесена в `microsoft/TypeScript`; у таблиці статусів API = «not ready» (стан на момент заморозки README) — [typescript-go README](https://raw.githubusercontent.com/microsoft/typescript-go/main/README.md). Це історичний документ, а не опис 7.1 API.
- Bun-сумісність `unstable/sync` має відомий дефект на POSIX: issue microsoft/TypeScript#64387 (створено 2026-09-22, open) — `SyncRpcChannel` читає приватне `stdout._handle.fd`, на Bun це `undefined` і конструкція sync API падає; коментар RyanCavanaugh (2026-09-22) посилається на upstream oven-sh/bun#39747 (untriaged) і PR oven-sh/bun#39760, що додає `_handle` у Bun — [microsoft/TypeScript#64387](https://github.com/microsoft/TypeScript/issues/64387). Наш локальний Windows/Bun 1.4.5 пробний запуск спрацював (див. вище) — тобто дефект платфомо/версійно-залежний, а не тотальний.
- Інші відкриті дефекти unstable API: microsoft/TypeScript#63885 (`typescript@7.0.2`, поганий `tsserverPath` дає голий `EPIPE` замість імені executable; open, updated 2026-10-24) — [issue 63885](https://github.com/microsoft/TypeScript/issues/63885); microsoft/TypeScript#64635 (API server на 7.0.2 у 25/25 процесів дає TS2345, якого `tsc` не дає; open, updated 2026-11-18) — [issue 64635](https://github.com/microsoft/TypeScript/issues/64635).
- Окремий пакет `@microsoft/ts*` як публічний JS API не знайдено: у 7.0/7.1 блогах і npm-маніфестах API живе всередині самого `typescript` під підшляхами; `@typescript/native` фігурує лише як npm-аліас (`"@typescript/native": "npm:typescript@^7.0.2"`) у прикладі Microsoft — [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/).

### Inferences

- Координаторова проба («лише version») і наявність `unstable/*` не суперечать одне одному: головний entry point справді порожній, а API лежить під підшляхами з префіксом `unstable/` (7.0.2) і без нього (7.1 beta/rc, але з іншою формою методів). Ставки: код, написаний під `unstable/sync` 7.0.2 (`updateSnapshot` → `Snapshot`), у 7.1 доведеться переписати під `createProgram`/`createSnapshot`.
- Для нашого Windows+Bun хоста `unstable/sync` 7.0.2 локально життєздатний (snapshot побудовано), але це нестабільна поверхня з відкритими багами діагностики і POSIX-Bun дефектом; як фундамент для довготривалих codemod-інструментів — ризиковано, для коротких census-проб — можливо.
- Очікувана траєкторія вендора: 7.1 stable принесе API під `typescript/sync|ast|...`; до того моменту офіційний шлях — side-by-side TS 6.0 (див. Питання 2).

### Gaps

- Дати stable-релізу 7.1 на 2026-12-15 не опубліковано в знайденому джерелі (є лише beta 2026-10-20 і RC 2026-12-04).
- Немає надійного джерела, що `unstable/*` із 7.0.2 формально підтримуватиметься після виходу 7.1; у маніфестах 7.1/7.2-dev префікс `unstable/` вже зник, що свідчить проти довгострокової підтримки старої форми.
- Повноту parity `unstable/sync` 7.0.2 vs classic API не вимірювано з джерел; issue 64635 показує розбіжності діагностики, масштаб невідомий.

## Питання 2: Split-brain — TS 5.9.x/6.x для тулзінгу при typecheck на TS 7: prior art, ризики розсинхрону парсера, продуктивність

### Takeaway

Split-brain — це офіційно рекомендований Microsoft шлях переходу на 7.0: окремий пакет `@typescript/typescript6` (6.0.2) віддає classic API і `tsc6`, а `typescript@7.0.2` дає `tsc`; для тулз, що імпортують саме `typescript`, Microsoft радить npm-аліас. typescript-eslint реалізував саме цю схему (classic peer `<6.1.0` + опційний `@typescript/native` ≥7.1-dev для експериментального backend).

### Cited Findings

- Блог TS 7.0 (2026-07-08): опубліковано `@typescript/typescript6`, що «re-exports the TypeScript 6.0 API», бінар `tsc6`; рекомендація для peer-залежних тулз: `"typescript": "npm:@typescript/typescript6@^6.0.2"` плюс `"@typescript/native": "npm:typescript@^7.0.2"`, щоб `npx tsc` лишався TS 7 — [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/).
- `@typescript/typescript6`: latest `6.0.2` (2026-07-06), main → classic `./lib/typescript.js`, bin `tsc6`, залежність `@typescript/old: npm:typescript@^6` — [npm registry @typescript/typescript6](https://registry.npmjs.org/@typescript%2ftypescript6). Окремо `typescript@6.0.3` вийшов 2026-04-16 і має повний classic API (`main: ./lib/typescript.js`, `types: ./lib/typescript.d.ts`, bin `tsc`+`tsserver`) — [npm registry typescript@6.0.3](https://registry.npmjs.org/typescript/6.0.3); `typescript@5.9.3` — так само classic (реліз на GitHub 2025-10-01) — [npm registry typescript@5.9.3](https://registry.npmjs.org/typescript/5.9.3), [GitHub release v5.9.3](https://github.com/microsoft/TypeScript/releases/tag/v5.9.3).
- Паритет парсера 6.0↔7.0 заявлений у typescript-go README: «Parsing/scanning — done. Exact same syntax errors as TS 6.0», «Program creation — Same files and module resolution as TS 6.0», «Type checking — Same errors, locations, and messages as TS 6.0» — [typescript-go README](https://raw.githubusercontent.com/microsoft/typescript-go/main/README.md) (вендор-заявка часів портування; не міряно на нашому корпусі).
- typescript-eslint як prior art: `@typescript-eslint/parser@8.76.0` (2026-12-14) має peer `typescript: >=4.8.4 <6.1.0`, тобто classic-лінія досі 6.x; `@typescript-eslint/typescript-estree@8.76.0` додатково має опційний peer `@typescript/native: npm:typescript@>=7.1.0-dev.20261009.1 || >=7.1.0-beta <7.1.0-dev` та `tsrs >=7.1.0-beta.tsrs2` — [npm registry @typescript-eslint/parser@8.76.0](https://registry.npmjs.org/@typescript-eslint/parser/8.76.0), [npm registry @typescript-eslint/typescript-estree@8.76.0](https://registry.npmjs.org/@typescript-eslint/typescript-estree/8.76.0).
- Той самий prior art створює тертя: typescript-eslint#13294 (2026-12-03, open) — опційний peer `@typescript/native` блокує strict pnpm-інсталяцію, коли проєкт тримає classic `typescript@6.0.3` для парсера і окремий аліас на `typescript@7.0.2` для typecheck; фікс/PR — #13318 «relax optional @typescript/native peer for pnpm» (2026-12-08) — [typescript-eslint#13294](https://github.com/typescript-eslint/typescript-eslint/issues/13294), [PR 13318](https://github.com/typescript-eslint/typescript-eslint/pull/13318).
- ts-morph: latest `28.0.0` (2026-04-12); `@ts-morph/common@0.29.0` бандлить локальний TypeScript через скрипт `bundleLocalTs.ts`, у devDependencies маніфесту `typescript: 6.0.2` — [npm registry ts-morph@28.0.0](https://registry.npmjs.org/ts-morph/28.0.0), [package.json @ts-morph/common@0.29.0](https://unpkg.com/@ts-morph/common@0.29.0/package.json). Питання сумісності з native tsc у dsherret/ts-morph#1621 досі open (updated 2026-10-28) — [ts-morph#1621](https://github.com/dsherret/ts-morph/issues/1621).
- ts-morph 28 отже не залежить від встановленого `typescript` у проєкті споживача: він несе власну копію TS 6.0.2 усередині `@ts-morph/common` — [package.json @ts-morph/common@0.29.0](https://unpkg.com/@ts-morph/common@0.29.0/package.json). Це і є фактична форма «окремий TS для тулзінгу» без аліасів у package.json споживача.

### Inferences

- Для цього проєкту split-brain має дві робочі форми: (а) аліас `"typescript": "npm:@typescript/typescript6@^6.0.2"` + окремий аліас TS 7 для `bun check` — але координатор локально довів, що пін `typescript@7.0.2` потрібен саме чекеру, тож міняти місцями треба обережно; (б) не чіпати пін чекера, а тулзи (census/codemod-скрипти, ts-morph) тягнуть власний TS 6.x — ts-morph робить це автоматично бандлом, для власних скриптів достатньо ізольованого devDep/окремого воркспейса з `typescript@6.0.3` або `@typescript/typescript6`.
- Ризик розсинхрону парсера між 6.0.x і 7.0.2 за вендором мінімальний для синтаксису (паритетична заява README), але семантика (checker) може відрізнятися швидше: issue 64635 уже показує розбіжність діагностики між native-сервером і `tsc` на 7.0.2. Для census це означає: синтаксичні підрахунки на TS 6 безпечні; висновки про типи — лише за TS 6 checker або за `bun check` TS 7.
- Продуктивність: classic TS 6 — JS, повільніший за native за заявою вендора «10x faster» у заголовку анонсу 7.0 (вендор-claim, не міряно тут) — [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/). Для разових census на ~6400 файлів координатор довів, що TS 5.9.3 впоралась; для повторюваних прогонів у CI це може стати вузьким місцем.

### Gaps

- Не перевірено локально, чи Bun (locker "hoisted", store у корені воркспейсу) коректно ставить обидва аліаси (`npm:@typescript/typescript6` + `npm:typescript@7.0.2`) і чи `bun check` продовжує бачити саме 7.0.2 після такого розщеплення — потрібна окрема проба на пісочниці перед впровадженням.
- Немає джерела про синтаксичні відмінності саме 5.9→7.0 (координатор використовував 5.9.3 успішно; офіційна лінія для тулзінгу в 2026 — 6.0.x, а не 5.9.x).
- Паритет парсера 6.0/7.0 — вендор-заявка з README портування, не незалежний аудит на нашому корпусі TS.

## Питання 3: oxc-parser (Rust NAPI, у дереві як knip-транзитив 0.160/0.161) — API, TS-покриття, коментарі/ренджи, активність 2025–2026, Bun

### Takeaway

`oxc-parser` — найсильніший синтаксичний кандидат: `parseSync(filename, code)` повертає ESTree-подібне дерево з TS-вузлами, `start/end` на кожному вузлі, коментарі окремим масивом; релізи щотижневі (0.160→0.163 за листопад–грудень 2026). Локально під Bun 1.4.5/Windows працює. Головне обмеження для переписування — друк дерева (generator) втрачає коментарі, тому правильна стратегія — точкові текстові правки за ренджами, а не regen файлу.

### Cited Findings

- Версії: `oxc-parser@0.160.0` (2026-11-23), `0.161.0` (2026-11-30), `0.162.0` (2026-12-07), `0.163.0` (2026-12-14, latest); engines `node ^20.19.0 || >=22.12.0`; залежність `@oxc-project/types` тієї ж версії; NAPI-биндинги під усі платформи включно з `win32-x64-msvc` — [npm registry oxc-parser](https://registry.npmjs.org/oxc-parser).
- Документація Oxc: парсер «Parses `.js(x)` and `.ts(x)`», «Passes all parser tests from Test262 and 99% from Babel and TypeScript» (вендор-заявка), приклад `const { program } = parseSync("test.js", 'alert("hello oxc & esrap");')`; застереження: «Today, comments are not printed. It will be supported thanks to oxc-parser #13285» — тобто друк через esrap втрачає коментарі — [Oxc Parser docs](https://oxc.rs/docs/guide/usage/parser.md).
- API-поверхня (локальний експортний набір у 0.161.0): `parseSync`, `parse`, `Visitor`, `visitorKeys`, `experimentalGetLazyVisitor`, `ParseResult`, `Severity` тощо — локальний факт: встановлений `oxc-parser@0.161.0` у `.bun`-store цього репозиторію.
- Локальна проба під Bun 1.4.5 (Windows x64): `parseSync("test.ts", code)` на TS-коді з `as const`, generic-функцією і `typeof` повернув `program.type === "Program"`, `errors.length === 0`, коментар `// hi` окремим елементом масиву `comments` (`{type:"Line", value:" hi", start:0, end:5}`), а вузли несуть `start/end` (напр. `VariableDeclaration`, `TSTypeAnnotation`, `TSNumberKeyword`) — локальна проба на встановленому `oxc-parser@0.161.0`.
- Активність: GitHub-релізи oxc щотижневі (crates_v0.163.0 — 2026-12-14, oxlint_v1.98.0 того ж дня) — [oxc releases](https://github.com/oxc-project/oxc/releases). Відкриті питання якості саме NAPI-шляху: oxc#24375 — SIGSEGV у napi на глибоко вкладених виразах (open, updated 2026-12-09) — [oxc#24375](https://github.com/oxc-project/oxc/issues/24375); oxc#30996 — запит на опційний token stream для ESTree-споживачів (open, 2026-12-08) — [oxc#30996](https://github.com/oxc-project/oxc/issues/30996).
- Продуктивність: документація заявляє «3x faster than swc parser» з посиланням на їхній бенчмарк-репозиторій (вендор-claim) — [Oxc Parser docs](https://oxc.rs/docs/guide/usage/parser.md). На нашому корпусі (~630 файлів) бенчмарк у цьому дослідженні не ганяли.

### Inferences

- Для census (читання) і точкових codemod (заміна піддіапазону тексту за `start/end`) oxc-parser може замінити TS AST уже сьогодні, причому без додавання нової залежності в сенсі дерева: 0.160/0.161 уже присутні транзитивно через knip (локальний факт: `.bun`-store містить обидві версії та win32-bиндинг).
- Коментарі в oxc-parser не прикріплюються до вузлів у стилі Babel (`leadingComments`), а лежать окремим масивом із ренджами — для переписувань це означає або splice-точкові правки (коментарі поза межами правленого ренджа лишаються недоторканими), або власне прикріплення за ренджами.
- Прямий прогін NAPI-бінаря під Bun доведено лише на Windows x64 / Bun 1.4.5 у локальній пробі; engines-поле вимагає Node ≥20.19/22.12, Bun його не enforced у пробі — але це спостереження, не гарантія вендора.

### Gaps

- Не виміряно швидкість і повноту покриття саме на наших ~630 TS-файлах (пробився лише smoke-тест одного сніпета).
- Немає джерела про гарантії стабільності ESTree-форми oxc на patch-версіях (релізний ритм щотижневий, 0.x-версіонування → breaking changes можливі між minor).
- Issue SIGSEGV на глибокій вкладеності (oxc#24375) не закрито; релевантність до нашого корпусу невідома.

## Питання 4: @babel/parser + @babel/traverse (+babel-types) — версії, зрілість TS-плагіна, коментарі, ергономіка переписування, продуктивність

### Takeaway

Babel у 2026 живе двома лініями: 8.1.x (latest, 15 груд. 2026) і 7.29.x, що досі релізиться тими самими комітами. TS-плагін — найстаріший і найповніший серед альтернатив; коментарі прикріплюються до вузлів (leading/trailing), traverse дає зручну мутаційну модель (`path.replaceWith`, scope). Ціна — JS-швидкість (повільніше за oxc/swc) і ризики generator-а (форматування/дужки при повній перегенерації файлу).

### Cited Findings

- Версії: `@babel/parser` і `@babel/traverse` — latest `8.1.8` (2026-12-15); паралельно `7.29.20` того ж дня; 8.1.6 — 2026-12-08, 7.29.18 — 2026-12-08 — [npm registry @babel/parser](https://registry.npmjs.org/@babel/parser), [GitHub releases babel](https://github.com/babel/babel/releases).
- Engines: `@babel/parser@8.1.8` вимагає `node ^22.18.0 || >=24.11.0`, а `@babel/parser@7.29.20` — лише `node >=6.0.0` — [npm registry @babel/parser@8.1.8](https://registry.npmjs.org/@babel/parser/8.1.8), [npm registry @babel/parser@7.29.20](https://registry.npmjs.org/@babel/parser/7.29.20).
- TS-синтаксис: парсер умикається плагіном `"typescript"` у `parserOpts`; документація сторінки @babel/parser описує його як парсер, що лежить в основі Babel — [Babel parser docs](https://babeljs.io/docs/babel-parser). Релізні нотатки 8.1.6/7.29.18 (2026-12-08) фіксують саме TS-парсерні виправлення: «Respect TypeScript import scopes», «Reject `#x as T` and `#x satisfies T`» (8.1.7) — [babel releases](https://github.com/babel/babel/releases) (ілюструє живу підтримку TS-синтаксису, не повноту покриття).
- Локальна проба під Bun 1.4.5: і `@babel/parser@8.1.6`, і `@7.29.18` успішно розпарсили TS-сніпет із `as const`/generics/`typeof` із плагіном `typescript`; коментар `// hi` прикріпився як `leadingComments` першого стейтмента; `@babel/traverse@8.1.6` імпортується як функція — локальні факти на встановлених пакетах у `.bun`-store цього репозиторію (8.1.5/8.1.6 та 7.29.18 уже присутні транзитивно).

### Inferences

- Для синтаксичного codemod із нетривіальною логікою (scope-aware заміни, перейменування біндингу) Babel traverse ергономічніший за ручний обхід oxc-дерева: є `path`, scope-аналіз, `babel-types` білдери та generator. Але повна перегенерація через `@babel/generator` ризикує змінити форматування/дужки навколо правки; для точкових замін безпечніше або generator+oxfmt по файлу, або splice за `loc/start/end` із Babel-дерева.
- Версійна дилема реальна: лінія 7.29.x досі релізиться (7.29.20 — 2026-12-15) і має мʼякі engines, а 8.x вимагає свіжого Node; під Bun 1.4.5 обидві лінії в пробі працювали, але engines у 8.x — формальний ризик для CI на старіших рантаймах.
- Продуктивність JS-парсера на ~600 файлів тут не мірялася; жодне знайдене первинне джерело не дає чесного порівняння babel-vs-oxc саме на TS-корпусі такого розміру (вендорські цифри — у Питанні 6).

### Gaps

- Немає виміру швидкості babel-парсингу на нашому корпусі і порівняння з oxc на тих самих файлах.
- Фіделіті коментарів у Babel при генерації (внутрішні/висячі коментарі, коментарі в порожніх блоках) первинним джерелом не задокументована в межах цієї розвідки; відома з практики, але тут не цитована.
- Не перевірено, яка саме лінія Babel (7.29 vs 8.1) транзитивно сидить у нашому дереві через які споживачі; у `.bun`-store є обидві.

## Питання 5: ast-grep — що нового в 2026, що впливає на вибір (фокус лише на новому)

### Takeaway

Нових TS-специфічних змін, що змінювали б вибір, у релізах 0.50–0.51.4 (жовт.–груд. 2026) не знайдено: зміни переважно outline/CLI/депси; `@ast-grep/napi@0.51.4` (2026-12-12) лишився тим самим програмним входом (`parseAsync`/`find`/`replace` на tree-sitter граматиках). Висновок попереднього дослідження (0.51.4) не змінився.

### Cited Findings

- `@ast-grep/napi@0.51.4` — 2026-12-12T21:46Z (latest); engines `node >=20.0.0`; NAPI-биндинги під win32/linux/darwin — [npm registry @ast-grep/napi](https://registry.npmjs.org/@ast-grep/napi).
- Релізи ast-grep: 0.51.4 (2026-12-12), 0.51.3 (2026-11-16), 0.51.2 (2026-11-11), 0.51.1 (2026-11-02), 0.51.0 (2026-10-15), 0.50.0 (2026-10-09); тіла релізів містять outline-фікси (Go/Java/Python), CLI-фікси та оновлення залежностей (tree-sitter 0.27.x, napi 3.16.x), без TS-grammar або napi-API змін — [ast-grep releases](https://github.com/ast-grep/ast-grep/releases).
- README `@ast-grep/napi` у репозиторії без змін концепції: «requires Node.js 20 or later», матриця підтримки node20/22/24 × Windows/macOS/Linux — [crates/napi README](https://raw.githubusercontent.com/ast-grep/ast-grep/main/crates/napi/README.md).

### Inferences

- ast-grep лишається інструментом патерн-заміни поверх tree-sitter граматик: для простого структурного переписування на кшталт `typeof x === "y"` → predicate він придатний так само, як раніше; для census із точними TS-вузлами він програє oxc/Babel за типізованими вузлами (див. Питання 6, tree-sitter).
- Відсутність TS-irrelevant шуму в релізах означає: оновлення з 0.51.4-іншої версії заради TS-АРІ сенсу не має; брати рівно ту версію, що вже досліджена координатором.

### Gaps

- Окремих @ast-grep/lang-typescript релізних нотаток, що описують покращення TS-граматики у 2026, у реєстрі/релізах не знайдено (пакет `lang-typescript` існує як глікері `@ast-grep/lang-typescript@0.0.8`, 2026-12-12, але без опису змін) — твердження «нічого нового» базується на тілах GitHub-релізів, а не на повному аудиті граматики.

## Питання 6: Інші парсери — meriyah, acorn(+acorn-typescript), tree-sitter-typescript, Sucrase, SWC, hermes-parser

### Takeaway

Жоден із цих варіантів не закриває потреби краще за oxc/Babel для TS-census/codemod: meriyah і acorn — без TS; acorn-typescript і tree-sitter-typescript на npm завмерли у 2024; Sucrase — transform-only без публічного AST; SWC парсер існує, але його JS API позначено deprecated; hermes-parser — Flow/JS-парсер без TypeScript.

### Cited Findings

- **meriyah 7.4.6** (2026-12-14): README прямо каже «Does NOT support TypeScript or Flow syntax», ESTree для JS, опції `ranges/loc/onComment`, JSX через опцію — [meriyah README](https://raw.githubusercontent.com/meriyah/meriyah/master/README.md), [npm registry meriyah](https://registry.npmjs.org/meriyah). Вердикт: непридатний для TS-корпусу напряму.
- **acorn 8.19.2** (2026-12-11) — ECMAScript-парсер, TS не підтримує сам по собі — [npm registry acorn](https://registry.npmjs.org/acorn). **acorn-typescript 1.4.13** останній реліз — 2024-01-03, далі тиша; відкриті issue 2024–2025 про сумісність із `acorn.walk` — [npm registry acorn-typescript](https://registry.npmjs.org/acorn-typescript), [acorn-typescript issues](https://github.com/TyrealHu/acorn-typescript/issues). Вердикт: мертвий для нових задач.
- **tree-sitter-typescript 0.23.2** — останній npm/GH реліз 2024-11-11 (далі релізів немає); дві граматики `typescript` і `tsx`, використання через queries — [tree-sitter-typescript README](https://raw.githubusercontent.com/tree-sitter/tree-sitter-typescript/master/README.md), [GitHub releases](https://github.com/tree-sitter/tree-sitter-typescript/releases). Вердикт: робочий для query-census, але npm-граматика завмерла у 2024 — ризик відставання від синтаксису TS 6/7; вузли не ESTree, переписування — лише splice за байтами.
- **Sucrase 3.35.1** (2025-11-19): трансформер (JSX/TS/Flow/imports) без публічного AST-API; README підкреслює архітектуру «transform each file independently», парсер форкнутий із Babel — [Sucrase README](https://raw.githubusercontent.com/alangpierce/sucrase/main/README.md), [npm registry sucrase](https://registry.npmjs.org/sucrase). Вердикт: не інструмент для AST-census/codemod (немає дерева для обходу).
- **@swc/core 1.16.31** (2026-12-15): має `parseSync(src, options)` → `Module/Script` і `printSync`, АЛЕ в `.d.ts` методи помічено `@deprecated Use Rust instead` / «JavaScript API is deprecated. Please use Wasm plugin instead» — [index.d.ts @swc/core@1.16.31](https://unpkg.com/@swc/core@1.16.31/index.d.ts), [npm registry @swc/core](https://registry.npmjs.org/@swc/core). Вердикт: функціонально придатний парсер, але вендор штовхає з JS-API геть; власний AST (не ESTree).
- **hermes-parser 0.37.0** (2026-07-14): README — «Can parse ES6, Flow, and JSX syntax», опції `flow: "all"|"detect"`, TypeScript у списку немає; main `dist/index.js`, залежність `hermes-estree@0.37.0` — [hermes-parser README (unpkg)](https://unpkg.com/hermes-parser@0.37.0/README.md), [npm registry hermes-parser](https://registry.npmjs.org/hermes-parser). Вердикт: Flow-перший, TS не підтримує — непридатний.
- Для контексту швидкісних заяв: Sucrase README наводить замір липня 2022 (Sucrase ~20x швидше за Babel на Jest-корпусі) — це стара вендор-цифра без warm-up, не застосовна як доказ для 2026 і нашого корпусу — [Sucrase README](https://raw.githubusercontent.com/alangpierce/sucrase/main/README.md).

### Inferences (one-line вердикти)

- meriyah — JS-ESTree без TS: повз.
- acorn — JS без TS; acorn-typescript — завмер 2024-01: повз.
- tree-sitter-typescript — queries+splice можливі, але граматика на npm завмерла 2024-11: лише якщо вже є інфраструктура на tree-sitter (ast-grep).
- Sucrase — transform-only, дерева немає: повз.
- @swc/core — parseSync є, але JS API deprecated вендором: запасний варіант, не перший вибір.
- hermes-parser — Flow/ES6/JSX без TS: повз.

### Gaps

- Не перевірено актуальність tree-sitter граматики поза npm-релізами (можливі коміти у репозиторії після 0.23.2 без релізу) — у межах розвідки релізи були останнім сигналом.
- Не ганявся жоден із цих парсерів на нашому корпусі; вердикти — за документами/релізами та наявністю TS-підтримки, не за бенчмарком.

## Питання 7: Матриця рішень за трьома use case-ами

### Takeaway

(1) Census: oxc-parser для суто синтаксичного підрахунку, TS 6.x (або ts-morph 28) — якщо потрібна TS-AST-точність включно з JSDoc/типами; `unstable/sync` 7.0.2 — робочий, але нестабільний. (2) Синтаксичний codemod (`typeof`→predicate): oxc-parser + точкові splice-правки за `start/end` (не друк дерева) або Babel traverse, коли потрібен scope; ast-grep — для простих патернів. (3) Семантичний codemod: лише checker-шляхи — TS 6.x classic / ts-morph 28 сьогодні, або експериментальний TS 7.1 native backend за prior art typescript-eslint; жоден синтаксичний парсер семантику не закриває.

### Cited Findings

- TS 6.x classic API повний і придатний як checker-основа: `typescript@6.0.3` main/types — [npm registry typescript@6.0.3](https://registry.npmjs.org/typescript/6.0.3); `@typescript/typescript6@6.0.2` re-exportить TS 6.0 API — [npm registry @typescript/typescript6](https://registry.npmjs.org/@typescript%2ftypescript6); ts-morph 28 бандлить TS 6.0.2 усередині — [package.json @ts-morph/common@0.29.0](https://unpkg.com/@ts-morph/common@0.29.0/package.json).
- Координатор локально довів TS 5.9.3 census на 6400 файлів (ground truth із завдання) — classic API робочий саме як census-інструмент.
- oxc-parser: parseSync + ESTree/TS-вузли + comments-масив + start/end локально під Bun — див. Питання 3; друк дерева втрачає коментарі (Oxc docs) — [Oxc Parser docs](https://oxc.rs/docs/guide/usage/parser.md), тому для codemod рекомендовано splice за ренджами, а не generator.
- Babel: TS-плагін + traverse + прикріплені коментарі локально під Bun для обох ліній 7.29/8.1 — див. Питання 4; релізна активність TS-парсерних фіксів 2026-12-08 — [babel releases](https://github.com/babel/babel/releases).
- typescript-eslint prior art для семантики на TS 7: PR #12803 (створено 2026-08-31, merged) додає opt-in `projectService.EXPERIMENTAL_backend: 'tsgo'` поверх native TS 7.1 API через IPC-адаптери (nativeNode/Type/Checker/Program adapters), що презентують classic-поверхню; автор прямо пише, що native на той момент місцями до ~1.5x повільніший за classic через відсутність bulk-API, і перелічує розбіжності AST (renumbering SyntaxKind, `defaultType` замість `default`, `postfixToken` тощо) — [typescript-eslint PR 12803](https://github.com/typescript-eslint/typescript-eslint/pull/12803). Issue #10940 (open) трекає цю роботу; статус-апдейт 2026-09-29 каже, що TS 7.1 підтримка «more and more stable», але bulk-API для оптимізації в ESLint наразі немає — [typescript-eslint#10940](https://github.com/typescript-eslint/typescript-eslint/issues/10940).
- Peer-обмеження ts-eslint: classic `typescript >=4.8.4 <6.1.0`; native-опція вимагає `@typescript/native >=7.1.0-dev.20261009.1` — [npm registry @typescript-eslint/typescript-estree@8.76.0](https://registry.npmjs.org/@typescript-eslint/typescript-estree/8.76.0). Тобто станом на грудень 2026 «semantics на TS 7» існує тільки як експериментальний backend на 7.1-dev/beta.
- `unstable/sync` 7.0.2 дає Program/Checker/Emitter (локальні `.d.ts`, Питання 1) і локально під Windows/Bun будує snapshot (Питання 1), але: POSIX-Bun дефект (issue 64387), розбіжності діагностики (issue 64635), EPIPE-ергономіка (issue 63885) — усі open.
- ast-grep 0.51.4 (2026-12-12) без TS-API змін — Питання 5; придатний для патернних переписувань, не для семантики.

### Inferences — матриця

| Use case | Рекомендований шлях сьогодні | Альтернатива | Чому саме так |
|---|---|---|---|
| (1) Read-only census (обхід AST, підрахунки) | `oxc-parser` 0.161/0.163 `parseSync` — уже в дереві, локально під Bun, ESTree+TS-вузли, коментарі окремо | TS 6.x classic (`@typescript/typescript6` або ізольований `typescript@6.0.3`) / ts-morph 28, якщо потрібна саме TS-AST-семантика вузлів (JSDoc, ієрархія батьків) | oxc найшвидший синтаксичний шлях без зміни пінів чекера; TS 6 — офіційно підтримуваний Microsoft міст на період до 7.1 stable |
| (1b) Census, якщо треба саме AST TS 7.0.2 без нових залежностей | `typescript/unstable/sync` Snapshot→Program.getSourceFile + `unstable/ast/is` | — | Локально доведено на Windows/Bun; але префікс `unstable/` і форма `updateSnapshot` не переживуть 7.1 |
| (2) Синтаксичний codemod (`typeof`→predicate, без типів) | oxc-parser: знайти вузли, замінити текст між `start/end` батьківського BinaryExpression, лишити решту файлу байт-в-байт, далі oxfmt | Babel traverse (`path.replaceWith`) коли треба scope/біндинги; ast-grep napi/CLI для тривіальних патернів | Splice за ренджами не чіпає коментарі поза правкою (друк oxc-дерева коментарі втрачає); Babel-генератор чіпає форматування ширше |
| (3) Семантичний codemod (narrowing, імпорти, діагностика-до-збереження) | Classic TS 6.x / ts-morph 28 (бандлений TS 6.0.2): повний checker, мутації через compiler API | TS 7.1 RC `typescript/sync` (`createProgram`/`createSnapshot`) за схемою адаптерів typescript-eslint PR #12803 — лише експериментально | Жоден синтаксичний парсер (oxc/Babel/SWC/meriyah/tree-sitter) не дає checker; native 7.1 шлях існує, але як EXPERIMENTAL_backend із відомими perf/AST-розбіжностями і peer-гейтом ≥7.1-dev |
| (3-alt) Семантика без залежності від версії TS у проєкті | ts-morph 28 як є (несе власний TS 6.0.2) | — | Не вимагає split-brain аліасів у package.json проєкту; ціна — TS 6 семантика, не 7.0.2, і open issue про native-сумісність (ts-morph#1621) |

### Gaps

- Не виконано пробу split-brain аліасів саме під Bun із locker "hoisted" цього репозиторію (чи `bun check` і далі бачить TS 7.0.2, коли `typescript` аліаслено на 6.0.2 для тулз) — перед впровадженням потрібен окремий локальний експеримент.
- Не прогнано жоден кандидат на повному корпусі (~630 файлів) для заміру часу/покриття; oxc/Babel вердикти спираються на smoke-проби одного сніпета під Bun.
- Стабільність `unstable/sync` 7.0.2 на POSIX/Bun не доведено (є протилежний відкритий issue); наш хост — Windows, де проба спрацювала.
- Дата stable-релізу TS 7.1 невідома на 2026-12-15; до неї стратегія «semantics на TS 7» лишається експериментальною.
