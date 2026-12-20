# Eliminating `unknown` parameters and `Record<string, unknown>` dictionaries in a large TypeScript codebase (2025–2026 patterns and tools)

UA-резюме: Найсильніший опублікований факт — TypeScript 7.0 (8 лип 2026) не постачає JS API, тому ts-morph і typescript-eslint мусять працювати на side-by-side TypeScript 6.x програмі, а не на пінованому TS 7.0.2; локально probe-підтверджені `typescript/unstable/sync+ast` підшляхи — окремий шлях для AST-обходу. Для звуження сигнатур немає опублікованих виміряних playbook'ів (findings/hour, defect rates) саме для internal `unknown`-параметрів — це чесна прогалина; робоча гіпотеза (inference): producer-first хвилі, одна схема-джерело на boundary, всередині — лише `z.output`/branded типи, `unknown` лишається тільки на вході `parse`. Для словників Zod 4.6 дає канонічний `z.json()` (рекурсивний union), з якого виводиться `JsonValue`; заміна `Record<string, unknown>` на `Record<string, JsonValue>` або schema-derived value type — механічна лише після того, як producer-и вже віддають цей тип. Oxlint JS-плагіни (alpha) підтримують fixers, але не type-aware rules, отже fixer може застосувати вже обраний тип, але не вивести його. Локальні дані координатора (без зовнішнього джерела): 1272 функції з `unknown`-параметрами (81% internal), 813 сайтів `Record<string, unknown>`; після механічних typeof-хвиль лишилось no-unknown-parameters 1578, no-unsafe-dictionary-type ~790, no-unknown-returns 144; контекст — Bun, TS 7.0.2 pinned, oxlint 1.96 anti-slop, zod 4.6.7, fast-check у дереві.

## Signature-narrowing at scale: migrating internal `value: unknown` parameters to concrete/schema-derived types

### Takeaway
No published, measured playbook (throughput or defect rates) for narrowing internal `unknown` parameters was found in 2025–2026 sources; the supportable pattern is producer-first compiler-driven waves where the concrete type is chosen at a decode boundary first, then the parameter is narrowed and caller errors are fixed wave by wave.

### Cited Findings
- TypeScript 7.0 was announced 8 July 2026 as a native port and "does not ship with an API"; Microsoft instead made TS 7.0 runnable side-by-side with TypeScript 6.0 for utilities needing programmatic compiler access (explicitly typescript-eslint), via `@typescript/typescript6` (`tsc6`), with a new API expected only in 7.1 — [DevBlog: Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
- The `typescript@7.0.2` npm package exports root `"."` to `./lib/version.cjs` (version-only) and exposes `./unstable/fs`, `./unstable/ast`, `./unstable/sync`, `./unstable/async` subpaths — matching the locally probe-verified Bun setup in the assignment context — [npm registry: typescript latest](https://registry.npmjs.org/typescript/latest)
- typescript-eslint's typed rules frame migration as incremental: `no-unsafe-argument` docs say that with many existing `any`s it "may be easier to skip the `no-unsafe-*` rules pending increasing type safety in unsafe areas" rather than enabling everything at once — [typescript-eslint: no-unsafe-argument](https://typescript-eslint.io/rules/no-unsafe-argument/)
- typescript-eslint's guidance is to prefer `unknown` over `any` for data of unknown type because `unknown` "doesn't allow using the value in any arbitrary, potentially unsafe way", and `no-explicit-any` ships a *suggestion* fixer that switches `any` to `unknown` (i.e. automated fixers ease into `unknown`, they do not narrow to concrete types) — [typescript-eslint blog: Avoiding `any`s](https://typescript-eslint.io/blog/avoiding-anys/)
- Oxlint JS plugins are ESLint-v9-compatible and support fixes, AST traversal, scope and control-flow analysis, but explicitly do **not** support "Lint rules that rely on TypeScript type-awareness" or custom parsers — [Oxc: JS Plugins](https://oxc.rs/docs/guide/usage/linter/js-plugins.html)

### Inferences
- Producer-first order follows mechanically from the above: narrowing a callee parameter from `unknown` to a concrete type breaks every caller that passes something wider or untyped, so producers (decode sites, previous pipeline stages) must already return the concrete type before the parameter wave; caller errors then become the compiler's wave list. This is an engineering inference, not a published measured playbook.
- The 81%-internal statistic (assignment context) is what makes this feasible at all: internal functions have enumerable, compiler-visible call sites in one program, unlike public/API surfaces. No source was found quantifying the internal/external split effect on migration cost.
- A practical wave shape consistent with the cited tooling: (1) annotate the producer's return with the schema-derived type, (2) narrow the immediate consumer parameter, (3) let `tsc` errors enumerate callers, fix top-of-wave, repeat. Fixers (oxlint/ESLint suggestions) only apply the already-chosen type textually across one file; choosing the type is a semantic step no cited tool automates.
- Expected defect risk concentrates where the chosen concrete type is wider than reality (silent acceptance) or narrower (false caller errors); the local golden-differential harness (assignment context) is the mitigation, and no published defect-rate numbers for this risk were found.

### Gaps
- No published findings/hour, defect-rate, or wave-size measurements for `unknown`-parameter narrowing specifically (searched 2025–2026 web; Brave returned 429/captcha, DuckDuckGo 202, Bing results were irrelevant for the suggested Shopify/Meta/Ramp queries — treated as "no reliable sources found", not as evidence of absence everywhere).
- No retrieved large-repo writeup (Shopify, Meta, Ramp) describing signature-narrowing migration order or codemod assistance; the suggested sources could not be confirmed from primary pages.
- Whether teams narrow parameters or instead delete the internal function / inline it (avoiding the signature entirely) is undocumented in the sources found.

## decode\<T\> boundary patterns: generic decode entrypoints, schema inference, branded types

### Takeaway
Zod 4.6's documented split is: `parse`/`safeParse` accept `unknown` at the boundary and return the strong output type; internal code should carry `z.output<typeof Schema>` (optionally branded), and `z.input` should appear only where a caller must construct pre-transform data — `unknown` belongs at the entrypoint, not in internal signatures.

### Cited Findings
- Zod 4.6 docs: `z.infer<typeof S>` extracts the output type; when input/output diverge (e.g. `.transform()`), `z.input<typeof S>` and `z.output<typeof S>` extract them independently (`z.output` ≡ `z.infer`) — [Zod basics: Inferring types](https://zod.dev/basics)
- Zod 4.6 docs on codecs: `.parse()` accepts `unknown` and returns the schema's output type, whereas `.decode()`/`.encode()` have strongly-typed inputs (`decode(12345)` on a string→Date codec is a compile error); codecs are explicitly recommended for "parsing data at a network boundary" with one shared schema — [Zod codecs](https://zod.dev/codecs)
- Zod 4.6 docs: `safeParse` returns a discriminated-union result (`{success:true,data} | {success:false,error}`), and `.validate()` is a boolean type guard that "is up to 16x faster than `.safeParse().success`" on invalid input because it stops at the first failure (vendor claim in official docs) — [Zod basics: Handling errors](https://zod.dev/basics)
- Zod branded types: `.brand<"Cat">()` attaches `z.$brand<"Cat">` to the inferred type by default on the **output** only (`z.input` stays unbranded `string`), branded data can only be obtained by parsing, and branding is static-only with no runtime effect; brand direction (`"in"`/`"out"`/`"inout"`) requires Zod 4.2+ — [Zod API (GitHub source)](https://raw.githubusercontent.com/colinhacks/zod/main/packages/docs/content/api.mdx)
- Zod structural-typing caveat documented by Zod itself: TypeScript is structural, so `Cat` and `Dog` with identical shape are mutually assignable unless branded — the reason brands exist after parse — [Zod API](https://zod.dev/api)

### Inferences
- The boundary line the Zod API mechanically supports is: exactly one `unknown`-accepting entrypoint (`schema.parse(raw)` / `safeParse`), everything downstream typed as `z.output` (branded where nominal distinction matters, e.g. two string-backed domain IDs that must not mix). Drawing the boundary at "every function" would reintroduce `z.input`/`unknown` parameters throughout, which the assignment's lint tiers are trying to eliminate.
- A generic `decode<T>(schema, raw: unknown): z.output<T>` helper is the natural single entrypoint shape: it localizes error mapping (the proven local stage-wise pattern with legacy error-message mapping, per assignment context) behind one signature, so internal functions never see `unknown`.
- Branding is worth its friction only where structural equivalence causes real mix-ups (IDs, units, states); brand on output only (default) means constructors of raw input shapes stay plain, matching "parse at boundary, construct freely inside" — inference from the documented default.

### Gaps
- No published team writeups stating where they draw the `unknown` boundary (entrypoints-only vs per-function) or measured costs of branded-type friction (extra casts at construction sites); fast-check-style differential evidence for boundary placement was not found in published sources.
- Zod docs do not state a recommended internal-function signature style (explicit `z.output` annotations vs inference); the boundary recommendation above is inference from API shapes, not vendor guidance.

## Dictionary elimination: `Record<string, unknown>` → schema-derived value types

### Takeaway
Zod 4.6 ships a canonical recursive JSON value (`z.json()`), so `Record<string, JsonValue>` with `type JsonValue = z.output<typeof jsonSchema>` is the drop-in replacement for unstructured dictionaries; the migration must still go producer-first, because changing a central alias cascades to every consumer at once.

### Cited Findings
- Zod 4.6 `z.json()` is defined as a recursive union schema: `string | number | boolean | null | JsonValue[] | Record<string, JsonValue>` (via `z.lazy` + `z.union` + `z.record(z.string(), jsonSchema)`) — [Zod API (GitHub source)](https://raw.githubusercontent.com/colinhacks/zod/main/packages/docs/content/api.mdx)
- Zod 4.6 codecs page shows the generic `json(schema)` codec pattern (`z.codec(z.string(), schema, {decode: JSON.parse-based, encode: JSON.stringify-based})`) as a copy-paste utility for string↔structured boundaries — [Zod codecs: Useful codecs](https://zod.dev/codecs)
- Zod `.parse()` returning a strongly-typed deep clone and `safeParse`'s discriminated union (above) mean a decoded `Record<string, JsonValue>` is produced in one step at the boundary rather than widened incrementally — [Zod basics](https://zod.dev/basics)
- typescript-eslint `no-unsafe-argument` allows passing `any` into `unknown`-typed parameters (e.g. `Set<unknown>`, `unknown[]`) — i.e. `unknown`-valued dictionaries are currently *permitted* by typed linting, so eliminating them is a stricter local policy than upstream defaults — [typescript-eslint: no-unsafe-argument](https://typescript-eslint.io/rules/no-unsafe-argument/)

### Inferences
- Variance/index-signature pitfalls to expect (inference from TS structural rules + the Zod record definition; verify with a local `tsc` probe before mass waves): (1) object literal types/`interface`s without an explicit index signature are not assignable to `Record<string, JsonValue>` in all positions, while type aliases with known props are — replacing an alias can therefore break producers that return interfaces; (2) `Record<string, unknown>` is assignable *from* almost anything, so narrowing the value type makes existing producers (returning `Date`, `Map`, class instances, `undefined` fields) fail — again producer-first; (3) recursive `JsonValue` makes `unknown`-typed external data (e.g. `JSON.parse` results, DB JSON columns) require a decode step, which is the point, but every such site needs a schema, not just a type annotation.
- Central-alias cascade risk: if 813 sites share a handful of aliases, changing the alias value type retypes all consumers in one commit — desirable once producers are ready, destructive before. Safer sequencing (inference): introduce `JsonValue`/schema-derived alias alongside the old one, migrate producers leaf-up, then flip consumers, then delete the old alias; measure alias fan-out (reference count) per alias to order waves.
- Where the dictionary is truly heterogeneous (plugin metadata, extensible bags), a discriminated per-key schema map (`z.record(z.string(), z.union([...]))` or a keyed object schema) beats a blanket `JsonValue` — inference; no published measurement found.

### Gaps
- No published measurements of index-signature assignability failures during `Record<string, unknown>` → `Record<string, JsonValue>` migrations, and no retrieved large-repo writeup of dictionary-type elimination waves (same search failures as above).
- Whether teams canonicalize on `z.output<typeof z.json()>` vs a hand-written recursive `JsonValue` type alias (and the inference-loop pitfalls of the hand-written form) is undocumented in sources found; Zod's lazy-union definition is the only primary-source shape retrieved.

## `unknown` returns (144 sites): explicit return-type annotation waves

### Takeaway
Explicit return types are a documentation/perf aid, not a type-safety upgrade by themselves: annotating `: unknown` satisfies a "no unknown returns" lint only cosmetically, while the real work is making the returned expression concrete — after which the annotation is mechanical.

### Cited Findings
- typescript-eslint `explicit-function-return-type` docs: TS can infer return types, explicit annotations add visual clarity and "can also speed up TypeScript type checking performance in large codebases with many large functions" (doc claim), with granular opt-outs (`allowTypedFunctionExpressions` default true, `allowHigherOrderFunctions` default true, `allowDirectConstAssertionInArrowFunctions` default true) — [typescript-eslint: explicit-function-return-type](https://typescript-eslint.io/rules/explicit-function-return-type/)
- typescript-eslint `no-unsafe-return` disallows returning `any`, `any[]`, or `Promise<any>` because returning an `any`-typed value "creates a potential type safety hole" — i.e. an explicit-but-`any`-backed return still fails typed linting even if annotated — [typescript-eslint: no-unsafe-return](https://typescript-eslint.io/rules/no-unsafe-return/)
- Oxlint's type-aware backend implements 60 of 62 typescript-eslint type-aware rules and needs `--type-check` separately from rule execution; both `tsgolint` (Go TS 7.0) and `tsrs` (Rust, TS 7.1-based) follow TS 7 config rules with some legacy options (e.g. `baseUrl`) unsupported — [Oxc: Type-Aware Linting](https://oxc.rs/docs/guide/usage/linter/type-aware.html)

### Inferences
- Mechanical case: return expression already has a concrete inferred type (the common case after parameter narrowing) — annotation is a copy of the inferred type, safe to automate with a TS-6-program codemod (see tooling section). Design case: inferred type widens (`{...}` object literal widening, union of branches, `Promise<unknown>` from an untyped await) — choosing the annotation changes what callers see, so it needs the same producer-first treatment as parameters.
- Ordering inference for the 144 sites: annotate returns *after* their parameter waves stabilize; annotating early freezes today's (possibly `unknown`-contaminated) inferred type into the signature and creates churn.
- `allowTypedFunctionExpressions: true` (upstream default) suggests a sane local policy: skip return annotations where the variable/property already carries the function type — reduces wave size without safety loss (inference).

### Gaps
- No published data on what fraction of `unknown`-return sites in real codebases are mechanical vs design decisions; the 144-site local tier's split is unknown from external evidence.
- The "explicit returns speed up checking in large codebases" claim is doc-level (vendor) guidance without retrieved measurements.

## Tooling specifics 2025–2026: ts-morph, typescript-eslint, oxlint JS plugins, codemod packs

### Takeaway
As of Dec 2026 the toolchain is split by the TS 7 API gap: ts-morph 28 bundles TypeScript 6.0.2 and typescript-eslint runs side-by-side on TS 6, while oxlint's own type-aware linting runs on native TS 7 ports; oxlint JS-plugin fixers are single-file text edits without type awareness, so signature waves need a TS 6 program (ts-morph or unstable-subpath API) to *decide* types and oxlint/ESLint fixers only to *apply* them. No dedicated codemod pack for `unknown`/dictionary elimination was found.

### Cited Findings
- ts-morph `28.0.0` was published 2026-04-12; it depends on `@ts-morph/common ~0.29.0`, whose latest `0.29.1` pins devDependency `typescript: 6.0.2` and builds by bundling a local TS (`bundleLocalTs` script) — ts-morph is therefore coupled to a bundled TS 6.x compiler API, not the project's TS 7.0.2 — [npm registry: ts-morph](https://registry.npmjs.org/ts-morph); [npm registry: @ts-morph/common latest](https://registry.npmjs.org/@ts-morph/common/latest)
- Microsoft's TS 7.0 announcement (8 July 2026) states TS 7.0 "does not ship with an API", a new/different API is expected in 7.1, and utilities like typescript-eslint should run side-by-side with TS 6.0 via `@typescript/typescript6` until then — [DevBlog: Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
- typescript-eslint docs are at v8.76.0; `restrict-template-expressions` defaults allow `any`/boolean/nullish/number/RegExp (`allowAny: true` etc.) while the strict config flips them to false — useful as a wave detector after narrowing, since newly-concrete types get checked — [typescript-eslint: restrict-template-expressions](https://typescript-eslint.io/rules/restrict-template-expressions/)
- Oxlint latest on npm is 1.98.0 (assignment context pins 1.96) — [npm registry: oxlint latest](https://registry.npmjs.org/oxlint/latest)
- Oxlint JS plugins: ESLint v9-compatible API, supported fixes/selectors/scope/control-flow, explicitly **not** type-aware rules or custom parsers; plugins are "currently in alpha" — [Oxc: JS Plugins](https://oxc.rs/docs/guide/usage/linter/js-plugins.html)
- Oxlint alternative plugin API (`createOnce`/`eslintCompatPlugin`): docs state it is not faster *yet* ("Right now it isn't. But it will be soon"), the `before` hook is not guaranteed to run on every file, and `RuleTester` exists for plugin tests — [Oxc: Writing JS Plugins](https://oxc.rs/docs/guide/usage/linter/writing-js-plugins.html)
- Oxlint automatic fixes are tiered: `--fix` (safe, behavior-preserving), `--fix-suggestions`, `--fix-dangerously` (aggressive, may break code) — signature rewrites that change types belong in the dangerous tier by construction — [Oxc: Automatic Fixes](https://oxc.rs/docs/guide/usage/linter/automatic-fixes.html)
- Oxlint type-aware linting runs via separate native backends (`tsgolint` = Go TS 7.0, `tsrs` = Rust TS 7.1-based) covering 60/62 typescript-eslint type-aware rules, warns very large codebases may hit high memory usage, and `--type-check` reports TS errors alongside lint — detection only, no codemod-fix generation for signatures — [Oxc: Type-Aware Linting](https://oxc.rs/docs/guide/usage/linter/type-aware.html)
- npm registry search for "typescript codemod unknown" returned unrelated packs (Storybook, Cloudflare, generic jscodeshift utilities) — no dedicated unknown/dictionary-elimination codemod pack surfaced — [npm search API](https://registry.npmjs.org/-/v1/search?text=typescript%20codemod%20unknown&size=8)
- fast-check's homepage carries only testimonial anecdotes (e.g. a property-based test finding parser bugs "in seconds", attributed to named engineers) — vendor/anecdote evidence for fuzzing parsers, not measured migration throughput — [fast-check](https://fast-check.dev/)

### Inferences
- Concrete stack for waves under the TS 7.0.2 pin (inference from the coupling facts): run ts-morph 28 (bundled TS 6.0.2) or the locally probe-verified `typescript/unstable/sync+ast` subpaths of 7.0.2 as the *decision* engine (find references, get inferred types at call sites, rewrite signatures), in a separate pass from `tsc` 7.0.2 checking; accept cross-version type-printing differences as a wave risk to validate with the type checker after each wave.
- Oxlint JS-plugin fixers can implement the *application* step (replace `value: unknown` with the precomputed concrete type text, add return annotations) file-locally and safely, but cannot choose the concrete type because type-aware rules/APIs are unsupported in JS plugins — any design claiming "oxlint fixer narrows signatures" must source the type externally.
- typescript-eslint type-aware rules are best used as wave *detectors/regressions gates* (`no-unsafe-*` lighting up when a narrowed signature exposes unsafe flows, `restrict-template-expressions` strict mode catching newly-exposed non-strings), run under its TS 6 side-by-side program — not as fixers for these tiers.
- Differential verification with fast-check (property: old `unknown` implementation vs new schema-decoded implementation agree on generated inputs, including error messages per the local golden-harness pattern) is supported only anecdotally in published sources; treat throughput claims as unproven (gap below).

### Gaps
- No published version-compatibility matrix for ts-morph 28 / typescript-eslint 8.76 against TS 7.0.2-with-unstable-subpaths was retrieved; the side-by-side TS 6 requirement is documented by Microsoft, but per-tool TS 7.1 API readiness dates are unknown.
- No dedicated codemod pack for `unknown`-parameter or `Record<string, unknown>` elimination was found in npm search or docs; jscodeshift/ts-morph are generic engines, so the transform itself must be authored locally.
- Oxlint JS-plugin fixer behavior at 1.96 (pinned) vs latest 1.98 — including whether `fix` application in JS plugins changed between versions — was not verified against release notes; the alpha status warning applies to both.
- fast-check differential-harness efficacy for signature waves (false-positive rate, shrink quality on error-message equivalence) has no published measurements in sources retrieved; only testimonial anecdotes exist.
