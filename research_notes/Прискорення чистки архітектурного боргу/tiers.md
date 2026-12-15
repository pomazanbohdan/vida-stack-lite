# Тактики усунення для трьох домінантних strict-lint тіров TypeScript: runtime `typeof` (3520), `unknown`-параметри (1576), `Record<string, unknown>` (813)

Контекст завдання (не зовнішнє джерело): Bun/TS agent framework, 6401 знахідок custom oxlint anti-slop правил (`no-runtime-typeof`, `no-unknown-parameters`, `no-unsafe-dictionary-type`, `no-unknown-returns`, `no-known-value-widening`); більшість `typeof`-сайтів — ручні валідатори недовірених payload (JSON-файли, рядки БД, IPC); поточний фікс — перенесення валідаторів у boundary-модулі з обґрунтованими suppression, повільний; повідомлення помилок мають лишатися байт-в-байт ідентичними, існують differential-тести. Локально ці імена підтверджено в `packages/agent/oxlint.config.json` (`anti-slop/no-runtime-typeof` тощо) — це контекст завдання/репозиторію, а не публічна документація.

Застереження щодо охоплення джерел: публічного каталогу oxlint (889 правил на момент фетчу) імена `no-runtime-typeof` / `no-unknown-parameters` / `no-unsafe-dictionary-type` не містять (у витягу правил знайдено лише несхожі, напр. `no-unknown-property`), тобто це локальні anti-slop правила — [Source](https://oxc.rs/docs/guide/usage/linter/rules.html). Опублікованої таксономії «% `typeof`-сайтів автоматично мапиться на предикат» у фетчених джерелах не знайдено; будь-які відсотки нижче — пропуски, а не оцінки.

## Питання 1: Каталог трансформацій `typeof` — що мапиться 1:1 на schema-предикати/type guards, що потребує кастомної логіки, що неремонтоване без редизайну; таксономії та фіксер-інструменти

### Takeaway
Базові примітивні перевірки (`string`/`number`/`boolean`/`Array.isArray`/object-not-null) є саме тими спеціальними формами, які TypeScript розуміє як type guards для narrowing, а з TS 5.5 — ще й виводить як inferred type predicates; це дає повторюваний 1:1 клас. Решта (`NaN`/`Infinity` семантика number, зайві ключі, збереження ідентичності об'єкта, кастомні cross-field інваріанти, байт-в-байт помилки) не збігається зі schema-бібліотечною семантикою за замовчуванням і вимагає явного мапінгу або boundary-обгортки, а не механічної заміни.

### Cited Findings
- TypeScript розглядає `typeof x === "number"` усередині перевірки як «special form of code called a type guard», а процес уточнення типів за такими перевірками називає narrowing — [Source](https://www.typescriptlang.org/docs/handbook/2/narrowing.html).
- TS 5.5 inferred type predicates: `(x: unknown) => typeof x === 'number'` раніше типізувався як `boolean`, тепер як `(x: unknown) => x is number`; аналогічно `<T>(x: T) => x != null` виводиться як предикат `x is NonNullable<T>` — [Source](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-5.html).
- Zod `z.number()` приймає лише finite number: `NaN` та `Infinity` відхиляються, для `NaN` потрібен окремий `z.nan()` — отже `typeof x === 'number'` (який пропускає `NaN`/`Infinity`) НЕ еквівалентний `z.number()` за замовчуванням — [Source](https://zod.dev/api?id=type-inference).
- Zod `z.object(...)` за замовчуванням СТРИПАЄ нерозпізнані ключі з результату; існують `z.strictObject` (помилка на невідомих ключах) і `z.looseObject` (пропускає невідомі ключі), а `.catchall(schema)` валідує значення невідомих ключів — тобто збереження зайвих ключів/ідентичності вхідного об'єкта не є поведінкою за замовчуванням — [Source](https://zod.dev/api?id=type-inference).
- Zod підтримує примітивні схеми `z.string()`, `z.number()`, `z.boolean()`, масиви, кортежі, union, discriminated unions (окрема оптимізація через дискримінатор, а не послідовна перевірка варіантів), `z.record(keySchema, valueSchema)` з виведенням `Record<string, string>` тощо — [Source](https://zod.dev/api?id=type-inference).
- Zod дозволяє кастомізувати повідомлення: майже кожен API приймає error-параметр, і кастомне повідомлення потрапляє в `message` issue; кожен issue має `code`, `path`, `message` при `safeParse` — [Source](https://zod.dev/error-customization).
- Valibot: `InferInput` — тип вхідних даних, `InferOutput` — тип результату `parse`/`safeParse`, і вони різняться лише при `optional`/`nullable`/`nullish`/`undefinedable` з default, `brand`, `readonly`, `transform`; також є `InferIssue` — [Source](https://valibot.dev/guides/infer-types.md). Valibot позиціонує себе як модульна schema-бібліотека зі стартом бандлу < 700 байт і статичним виведенням типів — [Source](https://valibot.dev/).
- Публічний oxlint має правило `typescript/no-explicit-any` з опцією `fixToUnknown` (автофікс `any` → `unknown`), але це не фіксер `typeof` → schema — [Source](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-explicit-any).
- Пошук GitHub API за `"like-ts"` не повернув ESLint-плагіна такого призначення (топ-результати — ігри та нерелевантні репозиторії), тобто підтвердженого публічного фіксер-інструмента класу «eslint-plugin like-ts» у цьому проході не знайдено — [Source](https://api.github.com/search/repositories?q=%22like-ts%22).

### Inferences
Каталог трансформацій для локального census (класифікувати кожен `typeof`-сайт ДО переписування; відсотки рахувати тільки з власного AST-підрахунку репозиторію, бо публічної таксономії немає):

| Патерн у старому валідаторі | Клас | Трансформація / застереження |
|---|---|---|
| `typeof x === 'string'` (+ опційно `.length`/regex/enum-включення) | A: 1:1 | `z.string()` / `v.string()` / власний предикат `isString(x): x is string`; length/regex — refinement, enum — `z.enum([...] as const)` (без `as const` enum у Zod виводиться як `string`, не union — зазначено в Zod-доках) |
| `typeof x === 'number'` голий | B: умовно 1:1 | **Пастка еквівалентності:** старий код пропускає `NaN`/`Infinity`, `z.number()` — ні. Вирішувати явно: або number-схема з дозволом (`z.number()` навмисно звужує — зміна поведінки!), або предикат без schema. Позначити в differential-тесті окремими кейсами `NaN`, `Infinity`, `-0` |
| `typeof x === 'number' && Number.isInteger(x)` / діапазонні перевірки | A/B | `z.int()` / `.min/.max/.multipleOf`; integer у Zod — safe integer range |
| `typeof x === 'boolean'` | A: 1:1 | `z.boolean()` / предикат |
| `Array.isArray(x)` + поелементна перевірка | A: 1:1 | `z.array(elem)`; якщо старий код НЕ перевіряє елементи — `z.array(z.unknown())` зберігає семантику, але не звужує тип елемента (див. Питання 3) |
| `typeof x === 'object' && x !== null && !Array.isArray(x)` + доступ до полів | B | `z.object(shape)` стрипає зайві ключі й не зберігає ідентичність; для збереження — `looseObject` або предикат, що лише перевіряє і повертає той самий об'єкт |
| `x === null`, `x === undefined`, union-ланцюги | A | `z.nullable/.optional/.nullish`; увага до `exactOptionalPropertyTypes`: Zod має `.exactOptional()` для відсутнього ключа без явного `undefined` |
| Перевірки `instanceof`, `Date`, класів | B | `z.date()` приймає лише `Date`-інстанс (рядок — fail); `z.instanceof(C)` повертає той самий об'єкт, на відміну від `z.object` |
| Cross-field інваріанти, залежності між полями, кастомні формати, умови з доступом до зовнішнього стану | C: кастомна логіка | Refinement (`z.string().refine(...)` у Zod; refinement-функції не повинні кидати) або лишається ручним кодом у boundary-модулі. Механічна заміна неможлива |
| Сайти, де `typeof` — класифікація для диспетчеризації (не валідація), напр. гетерогенні викинуті значення, невідомі помилки Node `fs` (локальний приклад suppression у `tooling/setup-delegate-worktree.ts`) | C: без власника схеми | Залишати в boundary з обґрунтуванням; schema тут недоречна, бо немає схеми-джерела істини. Це єдина легітимна категорія постійних suppression за теперішньої політики |
| Функції, що повертають boolean-предикат без перенесення звуженого значення далі | B (оптимізація обсягу) | З TS 5.5 inferred predicates: `(x: unknown) => typeof x === 'number'` уже типізується як type guard без ручної анотації — [Source](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-5.html). Масштабований прийом: **один** предикат/декодер у boundary-модулі проганяється під suppression, усі внутрішні виклики користуються звуженням без жодного `typeof` на місці |

Playbook, що масштабується (антипод one-guard-at-a-time):
1. **Census перед переписуванням:** AST/Grep-класифікація всіх 3520 сайтів за таблицею A/B/C. Публічного % покриття немає — міряти локально; саме цей підрахунок визначає, чи вигідна schema-бібліотека, чи власні предикати-комбінатори.
2. **Трек A (без нової залежності, мінімальний ризик еквівалентності):** центральні `isString/isNumber/isBoolean/isRecord/isStringArray…` предикати в boundary-модулі (єдине місце з `typeof` під одним suppression на файл/модуль). Інтер'єр отримує звуження через `x is T`. Семантика `NaN`/стрипінгу ключів зберігається тривіально, бо код той самий — лише перенесений.
3. **Трек B (schema-бібліотека лише там, де схема вже існує як джерело істини):** Zod або Valibot; тип виводиться (`z.infer` / `InferOutput`), а не дублюється вручну. Для байт-в-байт помилок: НЕ використовувати дефолтні повідомлення бібліотеки напряму — обгорнути `safeParse` і замапити issues (`code`+`path`) у старі рядкові повідомлення в boundary-шарі; кастомні повідомлення Zod (error-параметр) — лише якщо мапінг 1:1 за `path`.
4. **Заборонені механічні заміни:** `z.object` на місця, де зайві ключі чи ідентичність об'єкта спостерігаються тестами/кодером; `z.number()` на голий `typeof === 'number'`; будь-яка заміна без differential-прогону на корпусі (Питання 4).
5. Суппресії звести до boundary-файлів із машинно-перевірюваним списком (allowlist шляхів), щоб interior-`typeof` ловився лінтом як регресія, а не тонув у сотнях однорядкових коментарів.

### Gaps
- Немає публікованої таксономії часток `typeof`-патернів (string/number/boolean/array/record) і жодного виміряного «% auto-mappable» — потрібен локальний census репозиторію, у цьому проході не виконувався.
- Не підтверджено існування eslint-plugin «like-ts» або готового codemod `typeof` → schema-предикат; пошук GitHub API за `"like-ts"` релевантного плагіна не дав — [Source](https://api.github.com/search/repositories?q=%22like-ts%22).
- `typescript-eslint` type-aware правила (напр. `strictTypeChecked`) фіксів `typeof`→guard не надають; у фетчених сторінках фіксери є для `any`→`unknown`, не для рантайм-перевірок — [Source](https://typescript-eslint.io/blog/avoiding-anys).
- Не перевірено продуктивність/розмір Zod 4 vs Valibot на Bun саме для цього фреймворку (Valibot заявляє старт < 700 байт модульно — [Source](https://valibot.dev/), але це заява вендора, не вимір на цьому коді).

## Питання 2: `unknown`-параметри (1576) — wrapper-паттерни входу, міграція сигнатур функція-за-функцією без ламання викликачів, overloads vs generics

### Takeaway
`unknown` у сигнатурі — симптом відсутнього декодера на межі; масштабований фікс — один generic/overloaded decode-вхід на межу (JSON/БД/IPC), після якого внутрішні сигнатури звужуються у порядку потоку даних, а не blanket-пошук-заміною. Офіційна рекомендація typescript-eslint для вже існуючих unsafe-зон — не вмикати `no-unsafe-*` скопом, а посилювати типобезпеку інкрементно і користуватися точковими disable-коментарями для конкретних ситуацій.

### Cited Findings
- `unknown` майже завжди кращий за `any`, бо не дозволяє довільно-небезпечне використання значення; `no-explicit-any` має suggestion-фіксер до `unknown` — [Source](https://typescript-eslint.io/blog/avoiding-anys).
- Правило `no-unsafe-argument` (тип-чекнуте): у розділі «When Not To Use It» прямо сказано — якщо в кодібейзі багато існуючих `any`/unsafe-зон, увімкнути `no-unsafe-*` може бути важко; легше відкласти `no-unsafe-*` до зростання типобезпеки в unsafe-зонах і розглядати ESLint disable-коментарі для конкретних ситуацій замість повного вимкнення правила — [Source](https://typescript-eslint.io/rules/no-unsafe-argument).
- Type-checked лінтинг вимагає `recommendedTypeChecked`/`strictTypeChecked` пресету + `parserOptions.projectService` і несе перф-штраф цілого білду проєкту TS — [Source](https://typescript-eslint.io/getting-started/typed-linting).
- `unknown` дозволено передавати в `any`-позиції без спрацювання `no-unsafe-argument` натомість зворотне (unsafe) заборонено: правило дозволяє `any` → `unknown`, але забороняє `any` → конкретний тип — [Source](https://typescript-eslint.io/rules/no-unsafe-argument). Тобто `unknown`-параметр споживача — це «безпечна бухта», звуження сигнатури — breaking change для викликачів, які досі передають `unknown`.
- Oxlint `typescript/no-explicit-any` має опцію `fixToUnknown` і `ignoreRestArgs` — фіксер міняє лише запис типу, не сигнатурний дизайн — [Source](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-explicit-any).
- Valibot розділяє `InferInput` (що має прийти) і `InferOutput` (що повертає `parse`/`safeParse`), і вони різняться при transform/default/brand — тобто decode-вхід і внутрішнє представлення можуть мати різні типи в одній схемі — [Source](https://valibot.dev/guides/infer-types.md).
- Zod аналогічно розділяє `z.input` / `z.output` для схем із coercion/transform (напр. `z.coerce.number()` має input `unknown` за замовчуванням) — [Source](https://zod.dev/api?id=type-inference).

### Inferences
Wrapper-паттерн входу (один на кожну межу):
```ts
// boundary/decode.ts — єдине місце з unknown + typeof під suppression
export function decode<T>(schema: Schema<T>, input: unknown): T { /* safeParse mapping */ }
export const decodeDbRow = (input: unknown): DbRow => decode(DbRowSchema, input);
```
Внутрішній код скрізь отримує `DbRow`, ніколи `unknown`.

Порядок міграції функція-за-функцією (звуження сигнатури `unknown → Specific` — breaking; звуження треба робити від викликачів углиб або через перехідний міст):
1. **Категорія параметрів розбивається на три класи перед будь-якою заміною:**
   - (а) *справжня межа* (результат `JSON.parse`, рядок БД, IPC-payload, catch-змінна): лишати `unknown` ТІЛЬКИ в сигнатурі decode-функції; функція одразу декодує далі.
   - (б) *внутрішні хелпери*, чиї викликачі вже мають конкретні типи: звузити напряму — викликачі не зламаються, бо конкретний тип assignable до конкретного.
   - (в) *repr-агностичні утиліти* (порівняння, серіалізація, membership-предикати): локальні suppression-обґрунтування в репозиторії саме так і формулюють («boolean result carries no typed value onward») — для них `unknown` є чесним дизайном, але їх має бути мало і вони мають бути ізольовані в окремому модулі.
2. **Напрямок обходу:** від листя (leaf-утиліти без викликачів-споживачів `unknown`) до кореня, або від межі углиб за потоком даних. Ні в якому разі не «звужуй функцію і чини викликачі потім» масово — це каскад `tsc`-помилок; звуження вгору за графом викликів ламає всіх предків, звуження за потоком даних (спочатку декодер, потім найближчий споживач) ізолює кожен крок одним PR.
3. **Міст на перехідний період (тимчасово, з видаленням):** стара сигнатура `(input: unknown) => …` лишається deprecated-обгорткою, що делегує новому `(input: Specific) => …` після decode на вході; викликачі мігрують поступово, обгортка видаляється окремим кроком. Це не «dual-read назавжди», а фіксована умова видалення (відповідно до політики final-state у цьому репозиторії — міст без дати видалення неприпустимий).
4. **Generics vs overloads:**
   - `decode<T>(schema, input: unknown): T` — один підпис, виведення з аргументу-схеми; добре для багатьох форм однієї межі; ризик: T виводиться з об'єкта-схеми писати вручну. Для schema-бібліотек тип саме так і виводиться (`z.infer<typeof S>`), тому generic-обгортка природна.
   - Overloads `(s: Schema<A>): A; (s: Schema<B>): B; …` — точніші повідомлення помилок і виведення без generic-шумa, але дубльовані сигнатури і implementation-сигнатура всередині часто знову `unknown`, тобто overloads ховають, а не прибирають `unknown` (лише переміщують за лаштунки). Рекомендація (висновок, не джерельне твердження): generic decode для багатьох/змінних форм; overloads — лише для маленької фіксованої множини форм публічного API, де повідомлення помилок важливі.
   - Універсальний `<T>(x: T) => x is …` предикат із TS 5.5 inferred predicates — третій варіант для предикатів замість обох (див. Питання 1).
5. **Заборона:** не замінювати `unknown` на `any` під тиском (прямо проти рекомендації typescript-eslint: `unknown` безпечніший, а `no-unsafe-*` вмикати лише після зростання типобезпеки зон — [Source](https://typescript-eslint.io/rules/no-unsafe-argument)); не робити `parameter: Specific` без попереднього decode на всіх шляхах виклику.

### Gaps
- Не знайдено опублікованого кейсу/виміру саме міграції `unknown`-сигнатур у великому Bun/TS репозиторії (порядок, швидкість, кількість ламаних PR) — рекомендації порядку вище є висновками з типових властивостей assignability та порад typescript-eslint, а не виміряними даними.
- Не фетчилася окрема сторінка TS handbook про overloads/generics у цьому проході; твердження про tradeoffs — інференція.
- Публічних правил oxlint із назвою `no-unknown-parameters` немає (локальне правило), тому зовнішнього авторитетного визначення «дозволеного `unknown`» не існує — межу треба дефініціювати в політиці репозиторію (класи а/б/в вище).

## Питання 3: Усунення dictionary-типу — `Record<string, unknown>` → schema-derived типи, mapped types, альтернативи index signature; ризики variance та порядок міграції

### Takeaway
`Record<string, unknown>` — це «словник без схеми значення»; усунення полягає не в заміні запису типу, а в появі джерела істини для значення (схема → виведений тип), причому мігрувати треба від продюсерів (місць створення словника з відомими ключами/значеннями) до споживачів, інакше звуження value-типу ламає assignability ширших `Record<string, unknown>` у викликачів.

### Cited Findings
- Zod: `z.record(z.string(), z.string())` виводить `Record<string, string>`; `z.record(z.enum(["id","name","email"]), z.string())` виводить об'єкт із фіксованими ключами `{ id: string; name: string; email: string }`; числові ключі валідуються як «numeric string» — [Source](https://zod.dev/api?id=type-inference).
- Zod пастка: `z.record(enumKeys, v)` вичерпно вимагає ВСІ ключі enum у вході (відповідає `Record<"a"|"b", string>` у TS, де `{a: "foo"}` — помилка); для часткових ключів існує `z.partialRecord`, а `.default/.optional` у value-схемі робить ключ опційним на вході (`z.input` vs `z.output`) — [Source](https://zod.dev/api?id=type-inference).
- Zod `z.partialRecord(Keys, z.string())` виводить `{ id?: string; name?: string; email?: string }`; `z.looseRecord` пропускає невідповідні ключі незмінними і комбінується з `z.object(...).and(...)` для pattern properties — [Source](https://zod.dev/api?id=type-inference).
- Valibot: виведені `InferInput`/`InferOutput` можуть різнитися (optional/default/transform/brand) — для словників це означає, що «сирий словник на вході» і «типізований словник у коді» легально різні типи однієї схеми — [Source](https://valibot.dev/guides/infer-types.md).
- TypeScript utility types містять `Record<K, T>` як конструктор-об'єктного типу з ключами K і значеннями T — [Source](https://www.typescriptlang.org/docs/handbook/utility-types.html).
- `unknown` як value-тип словника не дозволяє безпечного використання значень без звуження (загальний принцип typescript-eslint: `unknown` майже завжди кращий за `any`, бо блокує довільне використання) — [Source](https://typescript-eslint.io/blog/avoiding-anys).

### Inferences
Каталог замін за походженням словника (визначати за місцем створення, а не за місцем використання):
1. **Фіксована множина ключів відома зі схеми/еному:** `Record<EnumKeys, SpecificValue>` або schema-derived (`z.infer`/InferOutput від `z.record(enum, value)`); якщо ключі можуть бути відсутні — `Partial<Record<…>>` / `z.partialRecord` (не `z.record(enum,…)` — він вимагатиме всі ключі, це зміна семантики).
2. **Довільні ключі, однорідні значення відомого типу:** `Record<string, SpecificValue>` зі схемою `z.record(z.string(), SpecificVonSchema)`; тип значення — виведений, не ручний дубль.
3. **Довільні ключі, гетерогенні значення:** чесний тимчасовий тип — `Record<string, JsonValue>` (рекурсивно визначений union: string|number|boolean|null|JsonValue[]|{[k:string]:JsonValue}), а НЕ `unknown`: `JsonValue` дає безпечні операції (ітерація, порівняння) без кастів на кожному читанні. Це інференція, у фетчених джерелах `JsonValue` не обговорювався.
4. **Словник — лише транспорт на межі (DB row / JSON):** лишати `Record<string, unknown>` ТІЛЬКИ як input-тип decode-функції, вихід — конкретний тип; саме тут `InferInput` vs `InferOutput` (Valibot) / `z.input` vs `z.output` (Zod) — [Source](https://valibot.dev/guides/infer-types.md), [Source](https://zod.dev/api?id=type-inference).

Ризики variance (висновок з assignability, не пряме джерельне твердження):
- Мутабельний `Record<string, T>` — контраваріантний за значеннями при записі: `Record<string, Specific>` НЕ assignable туди, де код записує довільні `unknown`, і навпаки широкий `Record<string, unknown>` не assignable до `Record<string, Specific>` без перевірки. Тому **звуження value-типу в сигнатурі — breaking для продюсерів**, а не для споживачів-читачів.
- Index-signature типи (`{ [k: string]: T }`) еквівалентні `Record<string, T>` для цих цілей; жодна перевага безпеки від запису їх іншим ім'ям не виникає.
- Міграція «спершу продюсери, потім споживачі»: (i) завести схему + виведений тип на місці створення значення; (ii) змінити тип продюсера; (iii) `tsc` покаже всіх споживачів, чиї очікування ширші за реальність, — чинити за потоком даних; (iv) `Record<string, unknown>` лишається лише в сигнатурах decode і в repr-агностичних утилітах (клас в Питанні 2).
- Readonly-альтернатива: `Readonly<Record<string, Specific>>` знімає частину мутабельних проблем при передачі між модулями (споживачі лише читають); це інференція-практика, у джерелах цього проходу не вимірювалася.

### Gaps
- Не знайдено виміряних даних про частоту пасток variance саме на `Record<string, unknown>` у великих TS-кодібейзах; розділ ризиків — інференція з семантики assignability.
- Не перевірено поведінку конкретних anti-slop версій `no-unsafe-dictionary-type` (чи дозволяє вона `Record<string, JsonValue>`, `Record<EnumKey, T>`, readonly-форми) — правило локальне, його код у цьому дослідницькому проході не вивчався.
- Порівняння schema-derived типів Zod проти Valibot саме для records у фетчених джерелах — описові (обидві виводять mapped-подібний об'єкт від enum-ключів), без бенчмарків чи вимірів `tsc`-часу.

## Питання 4: Equivalence safety nets на масштабі — differential fuzzing валідаторів, replay корпусу, mutation testing гардів; яка є доказова база

### Takeaway
Для байт-в-байт еквівалентності найсильніший доступний ланцюжок: (1) differential property `old(x) == new(x)` на генеративному фузінгу з orphan/shrunk контрприкладами, (2) replay зафіксованого корпусу production-like фікстур, (3) mutation testing саме на гардах (мутації equality/conditional/logical операторів). Доказова база в джерелах інструментів — переважно документація можливостей і анекдоти, а не контрольовані виміри catch-rate саме для валідаторів.

### Cited Findings
- fast-check: «arbitrary — не просто генератор випадкових значень, а генератор у парі зі shrinker»; при падінні shrinker «відкатує» вхід до простішого, напр. глибоко вкладений об'єкт колапсує до `[{ id: 0 }]`. Це означає, що контрприклад differential-тесту буде мінімальним і читабельним — [Source](https://fast-check.dev/docs/core-blocks/arbitraries/).
- fast-check працює як property-based тестування для JS/TS, не залежить від тест-раннера (Jest/Mocha/Vitest тощо), і на головній сторінці наведено свідчення розробників про знайдені баги (напр. Jake Bailey, Microsoft/TypeScript: додав fast-check юніт-тест для фазеру парсера і «за секунди» знайшов той самий баг) — це анекдотичне свідчення з homepage, не контрольоване дослідження — [Source](https://fast-check.dev/).
- fast-check API містить `anything`/`object`/`unknown`-подібні arbitraries та constraints для них (ObjectConstraints для `anything` і object), тобто вхід для differential-проперті «будь-який JSON-подібний payload» виражається нативно — [Source](https://fast-check.dev/docs/api/).
- StrykerJS підтримує JS/TS проєкти (TypeScript checker плагін існує) — [Source](https://stryker-mutator.io/docs/stryker-js/introduction/).
- Stryker підтримує мутатори, прямо релевантні гардам: negation рівності (`a == b ↔ a != b`, strict equality/inequality), logical operator negation (`a && b ↔ a || b`, `?? → &&`), conditional expressions — тобто мутаційне тестування здатне вбивати саме помилки в `typeof`/умовах валідаторів, якщо тести їх виконують — [Source](https://stryker-mutator.io/docs/mutation-testing-elements/supported-mutators/).
- Stryker incremental mode (з 6.2): відстежує зміни коду й тестів, повторно використовує попередній результат (`reports/stryker-incremental.json`), перевикористання можливе коли мутант убитий і тест-«вбивця» не змінився; є примусовий rerun через `--force` — це робить mutation-тестування гардів придатним для великих репозиторіїв інкрементно, а не лише повним прогоном — [Source](https://stryker-mutator.io/docs/stryker-js/incremental/).
- typescript-eslint застерігає: typed-правила дорогі (цілий білд проєкту), більшість користувачів споживає помилки через IDE-кеш і повний лінт ганяє лише перед пушем/CI — тобто навіть «повільні» перевірки на масштабі лягають у CI, а не в цикл розробника — [Source](https://typescript-eslint.io/getting-started/typed-linting).

### Inferences
Рекомендований safety-net стек для заміни валідаторів (у порядку сили для цієї задачі):
1. **Differential property (old vs new) — головний доказ еквівалентності.** Для кожного заміненого валідатора: `fc.assert(fc.property(payloadArb, (x) => deepEqual(runOld(x), runNew(x))))`, де `payloadArb` — суміш: (а) валідні за старою схемою payload-и (генератор від схеми/фікстур), (б) `fc.anything()`/JSON-подібні випадкові значення (валить обидві реалізації однаково або знаходить розбіжність), (в) навмисні крайові значення: `NaN`, `Infinity`, `-0`, `null`, `undefined`, масиви замість об'єктів, об'єкти з зайвими ключами, прототипні ключі (`__proto__`, `constructor`), не-JSON типи (`Date`, `function`, `symbol`, `bigint`). Результат порівняння включає НЕ лише accept/reject, а й байт-в-байт текст помилки та (де доречно) ідентичність/глибину виходу. Shrinker fast-check робить з падіння мінімальний контрприклад — [Source](https://fast-check.dev/docs/core-blocks/arbitraries/).
2. **Corpus replay:** усі існуючі фікстури/JSON-артефакти репозиторію + знеособлені production-подібні payload-и проганяються крізь обидві реалізації offline у тесті; це ловить те, чого генератори не вигадують (реальні форми даних). Нові розбіжності корпусу автоматично стають differential-кейсами.
3. **Mutation testing гардів (Stryker, incremental):** скоуп — лише boundary-модулі з валідаторами; мутатори equality/conditional/logical [Source](https://stryker-mutator.io/docs/mutation-testing-elements/supported-mutators/) відповідають саме на питання «чи наші тести взагалі відрізняють `typeof x === 'string'` від `typeof x === 'number'`/інвертованої умови». Не-вбиті мутанти в гарді = дірка в differential-корпусі, а не «поганий тест взагалі».
4. **Порядок впровадження safety net ДО заміни:** спочатку differential-харнес на старому коді (new = old wrapper), потім заміна реалізації за реалізацією за незмінного харнесу. Так будь-яке падіння — доказ розбіжності, а не артефакт нового тесту.
5. Межі: differential fuzzing доводить еквівалентність на розподілі генератора, не на всіх входах; mutation score доводить чутливість тестів, не коректність коду. Для байт-в-байт помилок потрібен окремий assert на тексті, а не лише на accept/reject.

### Gaps
- Контрольованих досліджень (catch-rate differential fuzzing/mutation саме для міграцій `typeof`-валідаторів, регресій у проді) у фетчених джерелах немає; є документація можливостей інструментів і анекдотичні свідчення на homepage fast-check — [Source](https://fast-check.dev/). Причинний вимір «ці методи ловлять N% регресій» відсутній — потрібен власний експеримент (посіяні мутації в гарди на backtest-історії репозиторію).
- Не перевірено сумісність StrykerJS/fast-check саме з Bun test runner цього репозиторію та вартість incremental-прогонів на 6401-файндинг кодібейзі — документація стверджує підтримку TS і incremental-режим з переюзаванням убитих мутантів [Source](https://stryker-mutator.io/docs/stryker-js/incremental/), але виміру на цьому коді немає.
- Corpus replay: джерела не дають числового покриття/ефективності replay проти fuzzing; співвідношення вище — інференція.

## Питання 5: Борг у тест-файлах (536 знахідок у tests/helpers) — окрема тактика/політика, typed fixture builders проти per-test suppressions, індустріальні вказівки щодо строгості лінту в тестах

### Takeaway
Надійної індустріальної вказівки «якої строгості лінт тримати в тестах» у фетчених авторитетних джерелах не знайдено; найближче джерельне правило — відкладати `no-unsafe-*` до зростання типобезпеки конкретних зон і вживати точкові disable-коментарі замість глобального вимкнення. З цього випливає диференційована політика: shared test helpers (фактично production-like код) тримати в суворому тірі, а per-test моки/фікстури — через typed builders із suppression лише на шві моку.

### Cited Findings
- typescript-eslint, `no-unsafe-argument`, «When Not To Use It»: якщо кодібейз має багато існуючих `any`/unsafe-зон, вмикати `no-unsafe-*` може бути важко; легше пропустити `no-unsafe-*`, доки не зросте типобезпека в unsafe-зонах, і розглядати disable-коментарі для конкретних ситуацій замість повного вимкнення правила — [Source](https://typescript-eslint.io/rules/no-unsafe-argument).
- typescript-eslint радить `unknown` замість `any` як безпечніший дефолт і надає suggestion-фіксер `any`→`unknown` у `no-explicit-any` — [Source](https://typescript-eslint.io/blog/avoiding-anys).
- Oxlint публічно має `typescript/no-explicit-any` з `fixToUnknown` та `ignoreRestArgs` — фікс запису типу, не політики для тестів — [Source](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-explicit-any).
- Публічний список правил oxlint сам по собі не містить тірових тестових винятків для імен anti-slop правил, бо таких правил у публічному oxlint немає — [Source](https://oxc.rs/docs/guide/usage/linter/rules.html).

### Inferences
Політика (позначено як інференція/думка, оскільки виміряного джерела немає):
1. **Розділяти три поверхні, а не два каталоги файлів:**
   - *Shared helpers/builders* (`tests/helpers/*` у завданні — 536 знахідок саме тут): це код, що імпортується багатьма тестами і мовчазно визначає форму фікстур. Тримати в СТРОГОМУ тірі нарівні з продакшном. Фікс для helpers — не suppression на кожен тест, а typed builders: `makeConfig(overrides: Partial<Config> = {}): Config`, `makeRow(...): DbRow`, фабрики повертають конкретний тип, жодного `unknown`/`Record<string, unknown>` у публічній сигнатурі білдера. Один раз виправлений білдер прибирає знахідки з усіх викликачів.
   - *Per-test моки та часткові об'єкти:* suppression допустима ЛИШЕ на шві (точка касту моку до інтерфейсу), з обов'язковим обґрунтуванням «mock seam». Per-test suppression без шва (розкидані по ассертах) заборонена політикою — вона маскує дрейф форми фікстури.
   - *Негативні тести валідаторів* (свідомо невалідні payload-и): тут `unknown`/`Record<string, unknown>` на вході тест-кейсу — це предмет тесту; коректна форма — `const bad: unknown = {...}` з подальшим викликом саме валідатора, а не касти `as unknown as X` по всьому тесту.
2. **Механіка лінту:** overrides у конфігу oxlint за патернами шляхів для `**/*.test.ts` можуть послаблювати лише правила, чиє послаблення не ховає дрейфу продакшн-типів (unsafe-call/member-access на моках), але НЕ послаблювати правила в `tests/helpers/**`. Це розширення джерельної поради «точкові disable-коментарі замість глобального вимкнення» на рівні каталогів: глобальне послаблення для всіх тестів заборонене, точкові шви — дозволені.
3. **Білдери проти suppressions за вартістю:** білдер — одноразова вартість + нуль подальших знахідок; per-test suppression — вартість на кожен тест і вічна підтримка списку. Для 536 знахідок, сконцентрованих саме в helpers, білдерна стратегія має домінувати за конструкцією (місце концентрації = місце фікса). Конкретний розподіл білдери/suppressions не вимірювався — це аргумент із структури витрат, не дослідження.
4. **Заборонені прийоми в тестах:** `as any` замість `unknown`-шва; `Partial<any>` у білдерах; копіювання продакшн-типів вручну в тестах (імпортувати виведений тип схеми — одне джерело істини, див. Питання 3).

### Gaps
- Не знайдено авторитетного індустріального роз'яснення/виміру про строгість лінту саме для тестів (напр. вплив на швидкість розробки, false-positive rate моках) у фетчених джерелах typescript-eslint/oxlint; знайдена лише загальна порада про точкові disable-коментарі та відкладання `no-unsafe-*` — [Source](https://typescript-eslint.io/rules/no-unsafe-argument). Політика вище — інференція з цього принципу та структури витрат.
- Не вивчено, як саме локальні anti-slop правила поводяться в тестах (чи є вже overrides у `packages/agent/oxlint.config.json` для тест-шляхів) — у цьому проході читався лише факт наявності правил у конфізі (контекст завдання), повна конфігурація не аудитувалася.
- Немає виміряного порівняння «typed builders vs per-test suppressions» за часом підтримки чи кількістю пропущених регресій; твердження в Inferences — структурний аргумент, а не дані.

## Загальні пропуски, що стосуються всіх тіров

- Жодного опублікованого виміру (2023–2026) частки `typeof`-сайтів за патернами, швидкості міграції `unknown`-сигнатур або catch-rate equivalence-методів саме для валідаторів у фетчених джерелах не знайдено; числа в завданні (3520/1576/813/536) — контекст репозиторію, а не публічна статистика.
- Публічного фіксер-інструмента `typeof`→schema не підтверджено; `typescript-eslint` та публічний oxlint дають фіксер лише для `any`→`unknown` — [Source](https://typescript-eslint.io/blog/avoiding-anys), [Source](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-explicit-any).
- Усі рекомендації порядку міграції, класифікацій і політики тестів вище позначено як Inferences; Cited Findings містять лише те, що прямо підтверджено джерелами.
