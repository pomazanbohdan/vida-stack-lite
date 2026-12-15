# Vite+ (Vite Plus, VoidZero) станом на грудень 2026 — оцінка проти нашого стека (Bun + oxlint 1.96.0 + TS 7.0.2 + bun test)

> Стек для оцінки подано замовником і локально не верифіковано в цій нотатці: Bun (bin/bun.ts обгортки, bunfig hoisted linker), TypeScript 7.0.2 pinned, oxlint 1.96.0 pinned + oxfmt, bun test (~630 TS-файлів, seed=113), Stryker відкладено через відсутність офіційного Bun runner. Усі факти про Vite+ нижче — з первинних джерел (npm registry, GitHub voidzero-dev/vite-plus, viteplus.dev, voidzero.dev, stryker-mutator.io), дата зрізу: 2026-12-15.

## 1. Що таке Vite+ у 2026: компоненти, версії, статус, релізний ритм

### Takeaway
Vite+ 1.0 вийшов лише 2026-09-28, актуальний реліз — vite-plus 1.10.0 (2026-12-09) з жорстко запіненими (=) версіями компонентів усередині. Це не заміна Vite, а «один tested stack»: Vite+Vitest+Rolldown+Oxc+oxlint+oxfmt+tsdown+Vite Task під CLI `vp`, плюс глобальний менеджер Node і пакетних менеджерів.

### Cited Findings
- Latest на npm: `vite-plus@1.10.0`, dist-tags: `latest=1.10.0`, `alpha=0.1.21-alpha.7` (старий), ліцензія MIT, автор VoidZero Inc. — [npm registry vite-plus latest](https://registry.npmjs.org/vite-plus/latest)
- Запіненні залежності vite-plus 1.10.0 (усі точні, через `=`): `oxlint =1.97.0`, `@oxlint/plugins =1.97.0`, `oxfmt =0.82.0`, `vitest 5.1.2` (+ `@vitest/spy|utils|mocker|browser|snapshot|pretty-format|browser-preview 5.1.2`), `vite: npm:@voidzero-dev/vite-plus-core@8.4.2000`, `tsrs =7.1.0-rc.1`, `@oxc-project/types|runtime =0.162.0`; у devDependencies `tsdown =0.23.9` — [npm registry vite-plus 1.10.0](https://registry.npmjs.org/vite-plus/latest)
- Команди/компоненти за анонсом 1.0: `vp create` (шаблони), `vp install` (PM проєкту), `vp dev` (Vite 8 + Rolldown), `vp check` (Oxfmt + Oxlint + type-check), `vp test` (Vitest), `vp build` (Vite 8 + Rolldown), `vp pack` (tsdown), `vp run` (Vite Task, кешований monorepo task runner), `vp env` (керування версією Node); один root `vite.config.ts` на все — [VoidZero blog: Announcing Vite+ 1.0](https://voidzero.dev/posts/announcing-vite-plus-1-0)
- Позиціонування: «It is neither a framework, nor a package manager and definitely not a replacement for Vite» — «ties the tools you already use into one tested stack» — [VoidZero blog: Announcing Vite+ 1.0](https://voidzero.dev/posts/announcing-vite-plus-1-0)
- `engines.node` у vite-plus 1.10.0: `^22.18.0 || ^24.11.0 || >=26.0.0`; бінарники `vp`/`vpr`/`vpx`, napi-таргети включно з `x86_64-pc-windows-msvc` та `aarch64-pc-windows-msvc` — [npm registry vite-plus latest](https://registry.npmjs.org/vite-plus/latest)
- Статус і дати: `v1.0.0` опубліковано 2026-09-28 («Vite+ 1.0 is stable»), перед ним `v1.0.0-rc.1` 2026-09-26 і `v1.0.0-rc.0` 2026-09-22 (назва релізу: «Vitest 5 migration and npm provenance checks»); бета вийшла в липні 2026 («since we shipped the beta in July») — [GitHub releases voidzero-dev/vite-plus](https://github.com/voidzero-dev/vite-plus/releases); [VoidZero blog: Announcing Vite+ 1.0](https://voidzero.dev/posts/announcing-vite-plus-1-0)
- Релізна історія до 1.0: 0.3.x у серпні–вересні 2026, 0.2.x у серпні, 0.1.x з альфа-циклом у квітні–травні 2026 (0.1.17–0.1.22, багато `-alpha.N`); репозиторій створено 2025-03-06, ~6796 stars на дату зрізу — [GitHub API releases](https://api.github.com/repos/voidzero-dev/vite-plus/releases?per_page=20); [GitHub API repo](https://api.github.com/repos/voidzero-dev/vite-plus)
- Темп 1.x: 1.1.0 (2026-10-07), 1.2.0 (10-14), 1.3.0 (10-16), 1.4.0 (10-23), 1.5.0 (11-04), 1.5.1 (11-09), 1.6.0 (11-11), 1.7.0 (11-17), 1.8.0 (11-24), 1.9.0 (12-03), 1.10.0 (12-09) — фактично щотижневий мінор — [GitHub releases voidzero-dev/vite-plus](https://github.com/voidzero-dev/vite-plus/releases)
- Встановлення: глобальне — `curl -fsSL https://vite.plus | bash` (macOS/Linux) або `irm https://vite.plus/ps1 | iex` (Windows PowerShell), є `vp-setup.exe`; CI — `voidzero-dev/setup-vp`; без глобалу — локальний `vite-plus` як devDependency і запуск через PM (`pnpm exec vp …`), або `npx --package=vite-plus@1.10.0 vp …` / `pnpm dlx --package=vite-plus@1.10.0 vp …` — [viteplus.dev](https://viteplus.dev/)
- Підтримані платформи глобального CLI: Linux x64/arm64 (glibc і musl), Windows x64/arm64, macOS x64/arm64; якщо prebuilt-бінарника нема — інсталяція падає з помилкою — [viteplus.dev llms-full](https://viteplus.dev/llms-full.txt)
- Мейнтейнери npm-пакета: VoidZero Inc. (`vitebot@voidzero.dev`), зокрема `yyx990803` (Evan You), `boshen`, `cpojer` тощо — [npm registry vite-plus latest](https://registry.npmjs.org/vite-plus/latest)
- Маркетингові цифри на головній (40× швидший білд за webpack, ~50–100× lint за ESLint, до 30× format за Prettier) — це заяви вендора про базові інструменти, не незалежна верифікація Vite+ як такого — [viteplus.dev](https://viteplus.dev/)

### Inferences
- Компонентний фіт проти нашого стека: Vite/Rolldown/tsdown нам зараз не потрібні (білди — bun scripts + tsc), oxlint/oxfmt уже є (але інші версії, див. §2), tsrs у `vp check` дублює/заміняє наш `tsc` 7.0.2 (див. §2), Vitest — єдина реальна нова цінність (див. §3), Vite Task перетинається з bin/bun.ts (див. §4). Тобто повне adoption купує переважно уніфікацію, а не нові функції під наш профіль.
- Upstream-порівняння на дату зрізу: vitest 5.1.2 у Vite+ = upstream latest 5.1.2 (не відстає); oxlint у Vite+ 1.97.0 vs upstream latest 1.98.0; oxfmt 0.82.0 vs upstream 0.83.0; tsdown bundled 0.23.9 vs upstream 0.23.10 — [npm vitest latest](https://registry.npmjs.org/vitest/latest); [npm oxlint latest](https://registry.npmjs.org/oxlint/latest); [npm oxfmt latest](https://registry.npmjs.org/oxfmt/latest); [npm tsdown latest](https://registry.npmjs.org/tsdown/latest)
- `vite` усередині Vite+ — це аліас на форк VoidZero `@voidzero-dev/vite-plus-core@8.4.2000` (версія виглядає як Vite 8.4.x із суфіксом), а не upstream `vite` (latest 8.4.4 на дату зрізу) — [npm vite-plus latest](https://registry.npmjs.org/vite-plus/latest); [npm vite latest](https://registry.npmjs.org/vite/latest)

### Gaps
- Немає незалежного підтвердження продукційного використання Vite+ великими кодовими базами: у анонсі 1.0 і llms-full пошук за «trusted / already used / in production» іменованих адоптерів не дав (лише загальна порада читати migration guide «if the project is in production»). Цифри завантажень на головній стосуються Vite/Vitest/Oxc, не Vite+ — [VoidZero blog](https://voidzero.dev/posts/announcing-vite-plus-1-0); [viteplus.dev](https://viteplus.dev/)
- Точна відповідність `vite-plus-core@8.4.2000` upstream Vite 8.4.x (які саме патчі VoidZero) із первинних джерел у цій вибірці не встановлена.

## 2. Піни/зчеплення версій: що буде з oxlint 1.96.0, TS 7.0.2, oxfmt

### Takeaway
Vite+ пінить компоненти всередині свого пакета точними версіями (`=`), міграція видаляє окремі devDependencies інструментів, а імпорт плагінів oxlint через `vite-plus/lint/plugins` гарантує саме бандловану версію. Задокументованого механізму «тримати свій oxlint 1.96.0 під `vp check`» не знайдено — вибір фактично «бандлована версія або окрема копія поза vp».

### Cited Findings
- Залежності vite-plus 1.10.0 запінені точно: `oxlint =1.97.0`, `oxfmt =0.82.0`, `tsrs =7.1.0-rc.1` — [npm registry vite-plus latest](https://registry.npmjs.org/vite-plus/latest)
- Міграція: `vite-plus` піниться на конкретну версію CLI, що мігрує, «never the latest dist-tag»; `vitest` у звичайному node-mode видаляється з маніфестів, бо його надає `vite-plus` транзитивно, і лишається/ додається лише коли «directly required»; напряму встановлені `@vitest/*` вирівнюються в lockstep із бандлованим Vitest — [viteplus.dev llms-full, Migration → Dependency Rules](https://viteplus.dev/llms-full.txt)
- Міграція видаляє devDependencies бандлованих інструментів: «Vite+ bundles Oxlint, Oxfmt, tsdown, @vitest/browser, and @vitest/browser-preview, so migration removes their devDependencies entries», але якщо пакет тримає інструмент у `dependencies`/`optionalDependencies`/`peerDependencies` — усі декларації (включно з dev-копією) зберігаються — [viteplus.dev llms-full](https://viteplus.dev/llms-full.txt)
- Імпорти плагінів переписуються на Vite+: `@oxlint/plugins` → `vite-plus/lint/plugins` тощо; «An import through Vite+ always matches the version of Oxlint that Vite+ bundles. You pin no second package.» — [viteplus.dev llms-full, lint plugins migration](https://viteplus.dev/llms-full.txt)
- `vp check` = Oxfmt + Oxlint + type-check через `tsrs` (oxc-project/tsrs); при ввімкнених `typeAware` і `typeCheck` у `lint.options` type-check іде «through the Oxlint type-aware path powered by tsrs» — [viteplus.dev llms-full](https://viteplus.dev/llms-full.txt); [viteplus.dev](https://viteplus.dev/)
- Для деклараційних білдів (tsdown `dts.generator: 'tsgo'`) міграція встановлює «TypeScript 7.1 or later» у пакет-постачальник компілятора (стабільний, або beta/RC, доки стабільний не вийде), але «Projects already building declarations with typescript@7.0 can keep using it» — [viteplus.dev llms-full](https://viteplus.dev/llms-full.txt)
- Peer-діапазони сумісні з нашим TS 7.0.2: `@voidzero-dev/vite-plus-core` приймає `typescript ^5.0.0 || ^6.0.0 || ^7.0.0 || ~7.1.0-0`; tsdown 0.23.10 — `^5.0.0 || ^6.0.0 || ^7.0.0` — [npm vite-plus-core latest](https://registry.npmjs.org/@voidzero-dev/vite-plus-core/latest); [npm tsdown latest](https://registry.npmjs.org/tsdown/latest)

### Inferences
- **oxlint 1.96.0**: під повним Vite+ `vp check`/`vp lint` працюватимуть на бандлованих 1.97.0 (1.10.0). Тримати 1.96.0 можна лише лишивши окрему standalone-копію поза vp-контуром (механізм збереження через dependencies/peerDeclarations існує для пакетів, що самі публікують інструмент, але це не задокументований escape hatch для звичайного проєкту). Наші кастомні JS-плагіни доведеться переімпортувати на `vite-plus/lint/plugins` (API має збігатися з бандлованою версією), або тримати їх на standalone oxlint.
- **TS 7.0.2**: peer-сумісний, але `vp check`-типчек піде бандлованим `tsrs =7.1.0-rc.1` (pre-release!), а не нашим запіненим 7.0.2. Це тиха заміна компілятора в одному з гейтів — ризик розбіжності діагностики з `tsc`-білдом; окремо флаг: RC-версія в продакшн-тулчейні лише ~3 місяці після 1.0.
- Кожне оновлення vite-plus = примусове оновлення oxlint/oxfmt/tsrs/vitest одним пакетом; незалежний pin одного компонента (наш поточний режим) із моделлю Vite+ несумісний за дизайном.

### Gaps
- У переглянутих docs (llms-full: override/toolchain/migrate) не знайдено налаштування на кшталт `lint.version` / catalog-override саме для oxlint усередині vite-plus; `vp toolchain` лише показує вибраний стек, не перевизначає його — [viteplus.dev llms-full](https://viteplus.dev/llms-full.txt)
- Не з'ясовано, чи мігратор збереже наш `--suppress-all` baseline oxlint 1.96.0 при переході на 1.97.0 (формат baseline між мінорами не перевірявся).

## 3. Vitest-кут і Stryker: чи розблоковує це офіційний vitest-runner

### Takeaway
Так, напряму: офіційний `@stryker-mutator/vitest-runner` (10.1.1) вимагає peer `vitest >=2.0.0` і працює з Vitest 5.1.2 — як upstream, так і бандлованим у Vite+. Але runner сам вимагає «bring your own vitest» у проєкті, форсить `coverageAnalysis: perTest` і вимикає власну coverage-звітність Vitest, тож провайдер `@vitest/coverage-v8` для Stryker не потрібен. Головна вартість — міграція тестів із `bun:test` на API Vitest (mocking відрізняється) і потреба в Node-рантаймі для запуску Vitest.

### Cited Findings
- У Vite+ 1.10.0 бандлований Vitest 5.1.2 — [npm vite-plus latest](https://registry.npmjs.org/vite-plus/latest); це ж upstream latest `vitest@5.1.2` з `engines.node ^22.12.0 || ^24.0.0 || >=26.0.0`, peer `vite ^6.4.0 || ^7.0.0 || ^8.0.0` — [npm vitest latest](https://registry.npmjs.org/vitest/latest)
- Vitest 5.0 вимагає Vite >= 6.4.0 і Node >= 22.12.0; `vite` став обов'язковим peer (Yarn треба ставити явно; npm/pnpm/Bun/Deno ставлять peers автоматично) — [Vitest docs: Migrating to Vitest 5.0](https://vitest.dev/guide/migration/)
- Міграція на Vite+ передбачає спочатку апгрейд upstream: prerequisites «Vite 7+ and Vitest 4+», завершити й провалидувати до старту Vite+-міграції — [viteplus.dev setup/migration prompt](https://viteplus.dev/)
- Stryker: `@stryker-mutator/vitest-runner@10.1.1` (latest), peer `vitest >=2.0.0`, `node >=22.0.0` — [npm vitest-runner latest](https://registry.npmjs.org/@stryker-mutator/vitest-runner/latest)
- Stryker docs: «This plugin does not come packaged with it's own version of `vitest`, instead install your own version of `vitest` in your project»; конфіг — `testRunner: "vitest"` + опції `vitest.configFile | dir | related`, `vitest.pool` (з 10.1.0, default `threads`) — [Stryker docs: Vitest Runner](https://stryker-mutator.io/docs/stryker-js/vitest-runner/)
- Неперевизначуваний режим runner: `coverage: { enabled: false }`, `includeTaskLocation: true`, `maxWorkers: 1`, `watch: false`, `bail: 1` (якщо не `disableBail`); coverage-звітність вимикається, бо StrykerJS використовує власний coverage analysis — [Stryker docs: Vitest Runner](https://stryker-mutator.io/docs/stryker-js/vitest-runner/)
- «Your `coverageAnalysis` property is ignored. The vitest runner plugin will always use `"perTest"` coverage analysis» — [Stryker docs: Vitest Runner](https://stryker-mutator.io/docs/stryker-js/vitest-runner/)
- Обмеження runner: підтримується лише `threads: true` (старіша формулювання сторінки) і не підтримується Browser Mode — [Stryker docs: Vitest Runner](https://stryker-mutator.io/docs/stryker-js/vitest-runner/)
- Vitest API: Jest-сумісний (`describe/test/expect`), моки — через `vi.fn / vi.mock / vi.spyOn` із hoisting-семантикою Vitest — [Vitest docs: Mocking](https://vitest.dev/guide/mocking/)
- Bun для порівняння: module-mock у bun:test — `mock.module(path, factory)`, підтримує і import, і require; `spy: true` модифікує значення in place — [Bun docs: Mocks](https://bun.com/docs/test/mocks)
- `@vitest/coverage-v8@5.1.2` існує як peer Vitest для звичайних coverage-звітів — [npm @vitest/coverage-v8 latest](https://registry.npmjs.org/@vitest/coverage-v8/latest)

### Inferences
- **Пряма відповідь щодо Stryker**: перехід тестів на Vitest (будь-який шлях — повний Vite+ чи upstream Vitest вручну) розблоковує офіційний runner без жодних додаткових передумов, крім Node >= 22 і `threads`-пулу. Per-test вартість — це сама суть Stryker coverage analysis: кожен мутант ганяє лише тести, що покривають змінений рядок; при цьому runner форсить `maxWorkers: 1` усередині Vitest (паралельність дає сам Stryker своїми воркерами) і `bail` на першому падінні. Провайдер coverage-v8 для мутаційного прогону не потрібен (runner вимикає coverage і рахує покриття сам) — v8 знадобиться лише якщо хочемо coverage-звіти в звичайному `vitest run`.
- **Нюанс повного Vite+**: мігратор Vite+ видаляє `vitest` із маніфестів (транзитивно через vite-plus), а Stryker вимагає «your own vitest in your project» — за правилами Vite+ це пряморенований випадок («kept or added only when directly required»), тож, імовірно, `vitest` + `@stryker-mutator/vitest-runner` доведеться тримати явними devDependencies у lockstep 5.1.2 — частина «single dependency» простоти губиться.
- **Міграція bun:test → Vitest**: `describe/test/expect` переважно drop-in (Jest-сумісність), але `mock.module(...)`, `spyOn` з Bun-семантикою та fake timers потребують аудиту й переписування на `vi.*`; Vite+ мігратор для Jest-проєктів навіть генерує «Vitest v4 compatibility settings» (напр. `fakeTimers.toNotFake` для Temporal) із інструкцією видаляти їх по одному після валідації — це непрямий індикатор тертя при зміні раннера — [viteplus.dev](https://viteplus.dev/)
- Vitest 5.x піднімає планку Node щонайменше до ^22.12 (upstream) / ^22.18 (vite-plus) — у нашому контурі це новий обов'язковий рантайм поруч із Bun (див. §4).

### Gaps
- Офіційного гайда «migrating from Bun test» у Vitest docs не знайдено (є лише from Jest / Mocha / попередні Vitest) — [Vitest migration](https://vitest.dev/guide/migration/); обсяг реальних несумісностей на наших ~630 файлах без репетиції не оцінити.
- Чи резолвиться бандлований через vite-plus Vitest у Stryker-runner без явної devDependency за hoisted-лінкера Bun — документально не підтверджено (див. «bring your own vitest» вище).

## 4. Bun-сумісність (`vp` під Bun?) і `vp run` проти bin/bun.ts

### Takeaway
Задокументована модель: `vp` і Vitest працюють на Node (глобальний CLI сам керує Node і пакетними менеджерами, включно з Bun як PM), а не під рантаймом Bun. Bun у Vite+ — це підтримуваний пакетний менеджер (shim, `packageManager`), і «Bun 1.4 support» з'явився ще в 0.3.0. `vp run` уміє кеш-орієнтовано запускати довільні package.json-скрипти, тож наші bun-обгортки як точки входу principово збережуться, але кешування й ізоляція змінюють їхню семантику.

### Cited Findings
- Без глобального CLI: «Use an existing Node.js runtime that satisfies `^22.18.0 || ^24.11.0 || >=26.0.0`» для CLI/мігратора — [viteplus.dev llms-full](https://viteplus.dev/llms-full.txt)
- Головна сторінка: «Manages your runtime and package manager — Use `node` automatically, with the right package manager selected for every project» (логотипи npm/pnpm/yarn/bun) — [viteplus.dev](https://viteplus.dev/)
- Глобальний CLI при ввімкненому env-management записує managed mode для шимів Node та npm, pnpm, Yarn і Bun; `vp env off [node|pm]` повертає перевагу системним інструментам; є преференції `VP_PM_MANAGER`, `VP_BUN_MANAGER` тощо — [viteplus.dev llms-full](https://viteplus.dev/llms-full.txt)
- Реліз 0.3.0 (2026-08-24) у назві: «… and Bun 1.4 support» — [GitHub releases](https://github.com/voidzero-dev/vite-plus/releases)
- Анонс: «It is neither a framework, nor a package manager»; `packageManager` у маніфесті обирає PM для `vp install/add/remove` — [VoidZero blog](https://voidzero.dev/posts/announcing-vite-plus-1-0); [viteplus.dev](https://viteplus.dev/)
- `vp run`: «runs tasks across workspaces with caching»; анонс: «vp run records which files, arguments, and environment variables a task actually used, so a cached task replays instantly if it is unchanged» і «make use of vp run's caching for arbitrary scripts, not only built-in commands» — [viteplus.dev](https://viteplus.dev/); [VoidZero blog](https://voidzero.dev/posts/announcing-vite-plus-1-0)
- Розмежування: `vp dev` / `vp test` — built-in інструменти; `vp run dev` / `vp run test` — проєктні скрипти/таски — [viteplus.dev](https://viteplus.dev/)
- Windows/nested: префікси env-змінних (`FOO=bar command`) працюють на кожній платформі без `cross-env`; вкладені `vp run` у скриптах інлайняться в окремі кешовані таски — [viteplus.dev llms-full, Environment](https://viteplus.dev/llms-full.txt)
- Міграцію монорепо треба робити з workspace root, щоб маніфести/каталоги/оверрайди/lockfile лишалися консистентними — [viteplus.dev](https://viteplus.dev/)

### Inferences
- **Bun як рантайм для `vp`/Vitest не задокументований**: підтримуваний шлях — Node (системний потрібної версії або керований глобальним vp). Для нас це означає другий рантайм у dev/CI замість «лише Bun»: vitest-прогони (і Stryker) їхали б на Node, тоді як наші bin/bun.ts-скрипти й далі могли б запускатися через `vp run`, що викликає їх як довільні скрипти.
- **Ризик для bin/bun.ts**: кешування `vp run` за вхідними файлами/аргументами/env може «переграти» результат раніше виконаного таску замість повторного виконання — для side-effectful обгорток (precommit, lint/knip-гейти) це семантична зміна, яку треба явно обходити таск-конфігом; механізм dependency-aware паралелізму по пакетах потенційно корисний для монорепо, але дублює/конкурує з нашою власною оркестрацією в bin/bun.ts.
- **Менеджмент-шари накладаються**: глобальний `vp env` хоче керувати і Node, і Bun/PNPM-шимами; наш контур уже пінить Bun через bunfig/скрипти і живе в workspace root над git-репо з hoisted linker — потенційний конфлікт джерел правди про версії PM; режим `vp env off pm` існує саме для таких випадків.
- Вартість міграції `vp run`: скрипти лишаються точками входу (низька ціна входу), але ретельно треба переглянути семантику кожного скрипта під кеш/паралелізм; watch-режим для тасків у вивчених уривках не описаний.

### Gaps
- Не знайдено документації чи тверджень про запуск `vp`/Vitest саме під Bun-рантаймом (напр. через `bun run vp test` або `bunx`) — статус: **невідомо/непідтримувано за docs**, потрібен локальний експеримент.
- Синтаксис відключення кешу для конкретного таску (opt-out) у вивчених розділах llms-full не витягнувся; як поводиться `vp run` із нашим hoisted-linker деревом і workspace root поза git — не задокументовано в переглянутому обсязі.

## 5. Зрілість і ризики: темп breaking changes, плагіни, Windows, продакшн

### Takeaway
Vite+ стабільний лише з 2026-09-28 (~11 тижнів на дату зрізу), до того — липнева бета і насичений 0.x з breaking-rename серій. Windows-підтримка заявлена й механічно присутня (prebuilt win32, PowerShell-інсталер, vp-setup.exe), але польових Bun+Windows кейсів не продемонстровано; іменованих продакшн-адоптерів у первинних джерелах не знайдено.

### Cited Findings
- 1.0.0: 2026-09-28; rc.0 (2026-09-22) — «Vitest 5 migration and npm provenance checks», rc.1 (2026-09-26) — «task cache settings move under `cache`» (тобто навіть у релізі-кандидатах міняли схему конфігу) — [GitHub releases](https://github.com/voidzero-dev/vite-plus/releases)
- 0.2.8 (2026-08-05) у назві релізу: «breaking VP_* environment variable renames»; 0.2.9 — фікс `vp run` усередині sandbox'ів Codex/Claude Code; 0.3.1/0.3.2 — нові `vp env`-механіки версій PM і «Oxlint plugin APIs» — [GitHub releases](https://github.com/voidzero-dev/vite-plus/releases)
- Після анонсу 1.0 заявлено недореалізоване: «Functionality such as remote caching, deeper monorepo diagnostics, `vp release`, and `vp docs` are planned for future versions» (у docs-навігації 1.10 уже є сторінка Remote Caching — статус варто перевіряти на момент adoption) — [VoidZero blog](https://voidzero.dev/posts/announcing-vite-plus-1-0); [viteplus.dev llms-full](https://viteplus.dev/llms-full.txt)
- Windows: PowerShell-інсталер `irm https://vite.plus/ps1 | iex`, окремий `vp-setup.exe`, optionalDeps містить `@voidzero-dev/vite-plus-win32-x64-msvc` і `-win32-arm64-msvc` версії 1.10.0 — [viteplus.dev](https://viteplus.dev/); [npm vite-plus latest](https://registry.npmjs.org/vite-plus/latest)
- Плагінна екосистема: «Continue using your favorite Vite plugins and package manager» (заява вендора), але `vite` у пакеті — аліас на `@voidzero-dev/vite-plus-core@8.4.2000`, а мігратор лишає декларацію `vite`, «pointed at the core alias» — [VoidZero blog](https://voidzero.dev/posts/announcing-vite-plus-1-0); [viteplus.dev llms-full](https://viteplus.dev/llms-full.txt)
- Міграція для великих проєктів: «`vp migrate` shows its plan before changing files, and large projects might need a follow-up» — [VoidZero blog](https://voidzero.dev/posts/announcing-vite-plus-1-0)

### Inferences
- **Breaking velocity**: патерн 0.x (щотижневі мінори + breaking renames) частково успадкували 1.x (щотижневі мінори, конфіг мігрував навіть між rc.0→rc.1). Для команди, що щойно запінила oxlint 1.96.0 і TS 7.0.2 саме заради стабільності baseline, це головний аргумент обережності.
- **Плагіни**: оскільки білд — Vite 8-ядро VoidZero (Rolldown), переважна більшість Vite-плагінів має працювати, але peer-залежності плагінів на `vite` упруться в аліас-форк; для нашого профілю (без Vite взагалі) це радше теоретичний ризик.
- **Windows**: механічні ознаки підтримки сильні (інсталер, exe, win32-бінарники, cross-platform env-префікси), проте якості саме связки Windows + Bun + hoisted workspace з первинних джерел не видно — це треба перевіряти пілотом, а не вірити сторінці.

### Gaps
- Польові звіти великих кодових баз на Vite+ у продакшні (особливо Windows) у переглянутих первинних джерелах відсутні; єдині «масштабні» згадки — маркетинговий приклад «400-package monorepo» в анонсі — [VoidZero blog](https://voidzero.dev/posts/announcing-vite-plus-1-0).
- Довгострокова політика підтримки мінорних 1.x (чи будуть breaking лише в мінорах) у вивчених документах не сформульована.

## 6. Фреймінг VoidZero vs ручне збирання; опції adoption для нас

### Takeaway
VoidZero протиставляє Vite+ «вартості самостійного складання тулчейну»: окремі конфіги, кадени, upgrade-гайди на кожен інструмент і дрейф між репозиторіями. Єдиний пін купує консистентність команд і один тестований апгрейд, ціною втрати незалежного пінінгу компонентів. Для нашого стека найдешевша цільова зміна — Vitest (upstream) без повного Vite+.

### Cited Findings
- Фреймінг вендора: кожен інструмент «brings its own config files, release cadence, commands, and its own upgrade guide»; проблеми — дрейф лінтера/форматера, CI ≠ локально, репозиторії на різних мажорах; команди змушені писати власні скрипти-оболонки, які «then need their own maintainers» — [VoidZero blog: The cost of assembling your own toolchain](https://voidzero.dev/posts/announcing-vite-plus-1-0)
- Обіцяна вигода: «A single vite-plus dependency replaces a cluster of dependencies (e.g., vite, vitest, eslint, prettier, tsup, turbo)… Upgrades become one version bump that is tested as a unit before releasing»; «No lock-in. Continue using your favorite Vite plugins and package manager…» — [VoidZero blog](https://voidzero.dev/posts/announcing-vite-plus-1-0)
- Механізм підтверджено міграційними правилами (§2): маніфести пакета стискаються до `vite-plus`, окремі devDeps інструментів видаляються, імпорти переписуються на `vite-plus/*` — [viteplus.dev llms-full](https://viteplus.dev/llms-full.txt)
- Поза Vite+ ті самі компоненти доступні офіційно й окремо: upstream `vitest@5.1.2`, `vite@8.4.4`, `oxlint@1.98.0`, `oxfmt@0.83.0`, `tsdown@0.23.10` на дату зрізу — [npm vitest](https://registry.npmjs.org/vitest/latest); [npm vite](https://registry.npmjs.org/vite/latest); [npm oxlint](https://registry.npmjs.org/oxlint/latest); [npm oxfmt](https://registry.npmjs.org/oxfmt/latest); [npm tsdown](https://registry.npmjs.org/tsdown/latest)

### Inferences
- **Що реально купує єдиний пін**: (1) сумісність версій гарантована вендором «as a unit» — мінус клас апгрейдних поломок через дрейф vitest↔vite↔oxlint; (2) один конфіг `vite.config.ts` і одна команда `vp check/test/run` скрізь; (3) мігратор, що механічно перешиває маніфести/імпорти. **Ціна**: втрата wave-стійкості наших пінів (oxlint 1.96.0, TS 7.0.2), примусовий ритм щотижневих мінорів, `tsrs` RC у типчеці, залежність від форку `vite-plus-core`, і Node як обов'язковий рантайм.
- **Опція A — повний Vite+**: міграція з workspace root після upstream-підготовки (Vite 7+/Vitest 4+ prerequisites припускають існуючий Vite/Vitest-проєкт; у нас ні того, ні іншого — анонс каже, що проєкт «does not even have to use Vite», але офіційний migrate-потік писано під Vite/Vitest-проєкти) — [VoidZero blog](https://voidzero.dev/posts/announcing-vite-plus-1-0); [viteplus.dev](https://viteplus.dev/). Вартість: переписування плагінних імпортів, втрата пінів, Node-менеджмент від vp, кеш-семантика `vp run` на bin/bun.ts. Ризик: найвищий із трьох; вигода під наш bun-центричний профіль найменша (Vite/build/pack не потрібні).
- **Опція B — лише Vitest (upstream, без Vite+)**: `vitest@5.1.2` + `vite@8.4.4` своїми devDeps; oxlint/oxfmt/TS/Bun-скрипти недоторкані. Розблоковує `@stryker-mutator/vitest-runner@10.1.1` напряму (peer `vitest >=2`), без конфлікту «bring your own vitest». Вартість: аудит і переписування mock-викликів із bun:test на `vi.*` у ~630 файлах, рішення щодо globals/fake timers, Node ≥22 у dev/CI поруч із Bun; `@vitest/coverage-v8` — лише якщо потрібні coverage-звіти (Stryker його не вимагає). Ризик: середній, зворотний (Vitest знімається без болю).
- **Опція C — зостатися**: зберігаємо Bun test, піни TS 7.0.2/oxlint 1.96.0, bin/bun.ts-оркестрацію; Stryker лишається відкладеним (офіційного Bun runner немає — передумова замовника), доки або з'явиться Bun-runner, або Vite+ відстоїться ще кілька мінорів/кварталів. Вартість: нуль зараз; ціна — відкладена мутаційна перевірка.
- Рекомендована логіка вибору: ціль («розблокувати Stryker») досягається опцією B без прийняття пінової моделі Vite+; повний Vite+ виправданий лише якщо командa свідомо хоче мігрувати білд/lint/news-цикл у модель VoidZero.

### Gaps
- Немає первинних даних про вартість міграції саме Bun-only проєкту (без Vite/Vitest) на Vite+ — офіційний потік передбачає попередній Vite 7+/Vitest 4+ апгрейд, тож B-опція для нас фактично передує A за будь-якого сценарію.
- Не перевірено, чи приймає Stryker vitest-runner Vitest, наданий транзитивно через vite-plus без явної devDependency (див. §3).
- Не оцінено реальний обсяг тестів, що використовують Bun-специфічне (`mock.module`, `spyOn` з in-place семантикою, preload/bunfig seed) — потрібен локальний grep-аудит перед вибором опції B.
