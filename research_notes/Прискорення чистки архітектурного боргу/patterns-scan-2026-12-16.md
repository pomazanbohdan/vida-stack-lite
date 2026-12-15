# Weekly pattern/tool scan — TypeScript lint-debt burn-down (2026-12-16)

Scope: changes since 2026-12-01 in oxlint, ts-morph, zod, tsrs, Vite+/Vitest, typescript-eslint, codemod tooling (ast-grep + entrants), and TypeScript itself. Primary sources checked 2026-12-16: npm registry metadata (`dist-tags` + `time`) and GitHub Releases/issues. Verdicts use shipped vs announced/roadmap distinction throughout. Stack context from the assignment: Bun + TypeScript 7.0.2 pinned (`typescript/sync` + `typescript/ast` subpaths), oxlint 1.96.0 pinned with custom JS plugins, oxfmt/zod 4.6.7/fast-check 4.11/knip 6.55 pinned; remaining tiers unknown-parameters ~1500, dictionary ~750, typeof residual ~420, unknown-returns 144, import cycles 41.

## oxlint: versions after 1.98.0, suppressions/baseline, JS-plugin API

### Takeaway
No 1.99/1.100 as of 2026-12-16 — 1.98.0 (2026-12-14) is latest. The two December releases matter for our mechanics mainly via JS-plugin raw-transfer/Bun fixes and one breaking `--no-ignore` change; neither release body mentions baseline/suppressions improvements or type-aware JS plugins.

### Cited Findings
- npm `latest` = 1.98.0, published 2026-12-14; version tail is `1.91.0 … 1.98.0` — no 1.99/1.100 exists yet — [npm registry: oxlint](https://registry.npmjs.org/oxlint)
- GitHub latest oxlint release is `oxlint_v1.98.0` (2026-12-14), preceded by `oxlint_v1.97.0` (2026-12-07); pinned 1.96.0 shipped 2026-11-30 — [oxc releases](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.98.0); [1.97.0](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.97.0)
- 1.98.0 BREAKING: bare `--no-ignore` now disables **all** ignore sources, with new `--no-ignore=<KIND>` for a single source — [oxlint 1.98.0 release](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.98.0)
- 1.98.0 JS-plugin transfer work: "Make raw transfer supported on all NodeJS versions and Bun", check runtime supports JS plugins before loading, buffers without NAPI-RS `Uint8Array`, `getNodeByRangeIndex` handling undefined properties — [oxlint 1.98.0 release](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.98.0)
- 1.98.0 also: TypeScript variant of `no-unused-private-class-members`, "Preserve TypeScript warnings in `--type-check`", structured performance work on raw-transfer deserializers — [oxlint 1.98.0 release](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.98.0)
- 1.97.0: `napi: Expose structured diagnostic codes`, three new JSDoc rules, and "Precompute SCCs for import/no-cycle (#28806)" — directly relevant to the 41-cycle tier as a perf change, not an API change — [oxlint 1.97.0 release](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.97.0)
- Neither the 1.97.0 nor the 1.98.0 release body contains any suppressions/baseline item or any type-aware-JS-plugin item (full bodies read) — [1.97.0](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.97.0); [1.98.0](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.98.0)
- Incidental same-day pair: oxfmt 0.83.0 shipped 2026-12-14 alongside oxlint 1.98.0 — [npm registry: oxfmt](https://registry.npmjs.org/oxfmt)

### Inferences
- **Verdict: APPLY NOW (with local probe)** for 1.96.0 → 1.98.0, because the raw-transfer/Bun and `getNodeByRangeIndex` fixes touch exactly our custom-JS-plugin lane; risk is bounded to two weekly minors but includes one breaking flag change.
- Local probe suggestion: bump in a worktree; (1) grep our configs/scripts for bare `--no-ignore`, (2) run the custom JS plugin harness under Bun and Node and diff rule fires, (3) re-run the import-cycle count to confirm SCC precompute only changes speed, not the 41-cycle set.

### Gaps
- Did not audit the full oxlint docs/config schema for undocumented suppressions changes between 1.96 and 1.98; absence is asserted only for the published release bodies.
- "JS plugin API stabilization" as a named milestone: no such announcement found in the December bodies; raw-transfer fixes are incremental, not a stabilization declaration.

## ts-morph: latest version and TS 7 compatibility

### Takeaway
Still 28.0.0 from April 2026, built on TypeScript 6.0 — no TS 7 support branch or release exists. IGNORE for TS7-native mechanics; WATCH the long-open compatibility issue.

### Cited Findings
- npm `latest` = 28.0.0, published 2026-04-12; no later release on any dist-tag (`rc` tag is a stale 2.0.4-rc from 2019) — [npm registry: ts-morph](https://registry.npmjs.org/ts-morph)
- 28.0.0's headline change is "feat(BREAKING): TypeScript 6.0" plus a standalone `printStructure` function — [ts-morph 28.0.0 release](https://github.com/dsherret/ts-morph/releases/tag/28.0.0)
- `@ts-morph/common` latest is 0.29.1 (2026-11-16), a patch after 28.0.0's `~0.29.0` dependency — no major/TS7 bump — [npm registry: @ts-morph/common](https://registry.npmjs.org/@ts-morph/common)
- Issue #1621 "ts-morph and Go based native tsc" (opened 2025-03-11, updated 2026-10-28) remains OPEN and asks whether ts-morph will be compatible with the Go-based compiler; the body contains no maintainer commitment — [oxc/ts-morph issue #1621](https://github.com/dsherret/ts-morph/issues/1621)
- Issue #1685 (closed 2026-09-07) discusses ts-morph's call pattern being expensive on TypeScript 7's native API, i.e. experimentation/discussion, not a shipped TS7 port — [ts-morph issue #1685](https://github.com/dsherret/ts-morph/issues/1685)

### Inferences
- **Verdict: IGNORE** as a TS7 vehicle — ts-morph remains a TS 6.0-JS-API tool, so any use is AST-only against a split-brain compiler; do not plan signature-narrowing waves around ts-morph semantic APIs on TS7 code.
- **Verdict: WATCH** issue #1621 for the first TS7-targeting release; nothing to probe today beyond confirming 28.0.0 still parses current syntax.

### Gaps
- Exact bundled TS 6.0.x patch level is not exposed in the npm metadata retrieved; the release body says only "TypeScript 6.0".
- GitHub code search for a `7.x` support branch was rate-limited (HTTP 403) during this scan; absence is asserted from npm dist-tags + releases + open issue, not from a branch audit.

## zod: 4.x developments since 2026-12-01

### Takeaway
Nothing shipped in December — 4.6.7 (2026-10-12) is still latest, matching our pin. No 4.7, no `z.json()`/decode-encode announcement in the window.

### Cited Findings
- npm `latest` = 4.6.7, published 2026-10-12; version tail `4.6.0 … 4.6.7`, all pre-December — [npm registry: zod](https://registry.npmjs.org/zod)
- GitHub releases confirm `v4.6.7` (2026-10-12) as the newest release, preceded by 4.6.6/4.6.5 in Oct/Sep — no December release — [zod releases](https://github.com/colinhacks/zod/releases/tag/v4.6.7)
- Non-latest dist-tags are stale: `canary` = 4.5.0-canary (2026-08-28), `beta` = 4.1.13-beta.0 (2025-10-15) — no active 4.7/canary line in December — [npm registry: zod](https://registry.npmjs.org/zod)

### Inferences
- **Verdict: IGNORE** — pinned 4.6.7 is current latest; no `z.json()`, decode/encode, or compile-perf change can affect the dictionary/`Record<string, CanonicalJsonValue>` producer narrowing this cycle.

### Gaps
- Unreleased `main`-branch work (decode/encode maturity, compile perf) was not audited; verdict covers shipped releases only.

## tsrs (oxc-project/tsrs): stable release, API vs rc line, Bun compatibility

### Takeaway
No stable release — the rc line advanced to 7.1.0-rc.5 on 2026-12-15 (targeting TS 7.1.1-rc). Critically, `tsrs/sync` crashes under Bun (open issue #1381, 2026-12-11), so Bun-hosted use of the sync API is blocked today.

### Cited Findings
- npm `latest` tag = 7.1.0-rc.5, published 2026-12-15; the version tail runs `7.1.0-beta.tsrs9 → rc.1 … rc.5` — no non-rc stable — [npm registry: tsrs](https://registry.npmjs.org/tsrs)
- rc.5 release states it "still targets TypeScript `7.1.1-rc` (`microsoft/TypeScript@752806420946`)" — [tsrs 7.1.0-rc.5](https://github.com/oxc-project/tsrs/releases/tag/v7.1.0-rc.5)
- rc.5 fixes a `--fast` cross-file error loss (57/300 seeded runs missed TS2705 → 300/300 now report it), shares inferred return types across `--fast` checkers, frees unreferenced lint trees (~12% peak RSS), and checks `compilerOptions.types` `.d.ts` files with project tsconfig — [tsrs 7.1.0-rc.5](https://github.com/oxc-project/tsrs/releases/tag/v7.1.0-rc.5)
- rc.1 (2026-12-06) caught up to TS 7.1.1-rc and adopted TS-matching versioning ("match typescript major.minor, starting at 7.1.0-rc.1"), with a string of checker perf commits — [tsrs 7.1.0-rc.1](https://github.com/oxc-project/tsrs/releases/tag/v7.1.0-rc.1)
- Open issue #1381 (2026-12-11): `tsrs/sync` crashes on Bun — `TypeError: undefined is not an object (evaluating 'stdout._handle.fd')` in `SyncRpcChannel`; reproduced identically with `typescript/sync` from TS 7.1.1-rc, which shares the transport code; a prototype fd-3-pipe workaround passed on macOS arm64 only — [tsrs issue #1381](https://github.com/oxc-project/tsrs/issues/1381)

### Inferences
- **Verdict: WATCH** for stable; rc.5 proves the rc line is actively hardening (the cross-file `--fast` fix matters if tsrs is used as a wave detector), but an rc targeting an RC compiler is not a pin candidate.
- **Verdict: APPLY NOW only as a Node-hosted probe** — run the assignment's suggested repro (`bun -e 'import { API } from "tsrs/sync"'` vs the same under Node) to re-confirm #1381 on our Bun version before any coordinator-central lane assumes Bun+tsrs/sync; until fixed upstream, keep tsrs lanes on Node or behind the async API.
- Note on the assignment's "API changes vs rc.5": rc.5 **is** the current head; the meaningful delta is beta.tsrs7/rc.1 (what Vite+ 1.10 bundled) → rc.5, dominated by `--fast` correctness/perf, not public API breaks.

### Gaps
- No official Bun-compatibility statement in the tsrs README/releases was found during this scan; Bun status rests on issue #1381.
- Separate-file-order `--fast` issue #1371 remains open per the rc.5 notes; its severity for our codebase is unprobed.

## Vite+ / Vitest: maturity, Bun support for `vp`, Vitest 5.x, Stryker relevance

### Takeaway
Vite+ 1.10.0 shipped 2026-12-09; 1.11.0 is an open release PR (2026-12-15), not shipped. No official "`vp` runs under Bun" statement found — `vp` remains a native binary with Node shims; Vitest 5.1.2 is latest stable, 5.2 is beta-only; Stryker's Bun test-runner requests remain open feature requests.

### Cited Findings
- npm/GitHub latest Vite+ = 1.10.0 (2026-12-09); it bundles oxlint 1.97.0, oxfmt 0.82.0, tsrs 7.1.0-rc.1, Vite 8.4.2, and stops Vite plugins from mutating `check`/`pack`/`run`/`staged` settings (config is now read without running plugin hooks) — [vite-plus 1.10.0 release](https://github.com/voidzero-dev/vite-plus/releases/tag/v1.10.0); [npm registry: vite-plus](https://registry.npmjs.org/vite-plus)
- Vite+ 1.11.0 exists only as open PR #3898 (opened 2026-12-15); the `v1.11.0` release tag returns 404 — announced, not shipped. Its body lists bundled upgrades to oxlint 1.98.0, tsrs 7.1.0-rc.4, oxfmt 0.83.0, Vite 8.4.3, Vitest unchanged at 5.1.2 — [vite-plus PR #3898](https://github.com/voidzero-dev/vite-plus/pull/3898)
- The 1.11.0 PR body notes Linux `vp run` file-tracking now records Bun's direct-syscall file accesses for cached tasks — this is Bun-as-workload under `vp`, not `vp` hosted on Bun — [vite-plus PR #3898](https://github.com/voidzero-dev/vite-plus/pull/3898)
- Vitest latest stable = 5.1.2 (2026-11-25); 5.2.0-beta.2 shipped 2026-12-10 as a prerelease with experimental items (`fakeTimers`, `examples`, `expect.sometimes()`, failed-seed divergence display, promoted OpenTelemetry) — [npm registry: vitest](https://registry.npmjs.org/vitest); [vitest 5.2.0-beta.2](https://github.com/vitest-dev/vitest/releases/tag/v5.2.0-beta.2)
- Vite core latest = 8.4.4 (2026-12-15), a patch within days of 8.4.0–8.4.3 — [npm registry: vite](https://registry.npmjs.org/vite)
- StrykerJS: "Support bun test runner" (#4439, opened 2023-09-27) and "Add Bun test runner plugin to @stryker-mutator scope" (#5424, opened 2025-07-07) are both still OPEN — [stryker-js #4439](https://github.com/stryker-mutator/stryker-js/issues/4439); [stryker-js #5424](https://github.com/stryker-mutator/stryker-js/issues/5424)

### Inferences
- **Verdict: WATCH** Vite+ 1.11.0 — probe after it actually releases, mainly because its bundle jumps our pinned oxlint/tsrs/oxfmt in one step; the plugin-hook config restriction in 1.10 is the one behavior to re-check against any `vp check` usage.
- **Verdict: IGNORE** Vitest 5.2 beta for burn-down purposes (experimental diagnostics features, no wave-detector rules); Vite 8.4.x patches are churn.
- **Verdict: WATCH (no movement)** on Stryker+Bun: no official Bun test-runner plugin shipped or announced since 2026-12-01; mutation runs remain Node/Vitest-hosted — relevant only if a future wave wants Stryker-under-Bun differential checks.

### Gaps
- No authoritative statement found on running the `vp` CLI itself under the Bun runtime (GitHub search `run vp with bun` returned no issues); absence-of-evidence only.
- Vite+ 1.11.0 contents may change before merge; cited from the open PR body.

## typescript-eslint: v8.x latest, wave-detector rules, tsrs backend

### Takeaway
8.76.0 (2026-12-14) is latest; December added an experimental tsrs native backend to typescript-estree but no new `no-unsafe-*` rule, no `restrict-template-expressions` change, and no new codemod-grade fixer relevant to unknown-parameter waves.

### Cited Findings
- npm `latest` = 8.76.0 (2026-12-14); 8.75.0 shipped 2026-12-07 with a single feature (`no-unused-vars` suggests removing unused type aliases/interfaces) — [npm registry: typescript-eslint](https://registry.npmjs.org/typescript-eslint); [v8.75.0](https://github.com/typescript-eslint/typescript-eslint/releases/tag/v8.75.0)
- 8.76.0 features: "typescript-estree: add tsrs as an experimental native backend (#13359)", `runExternalCode` option for the tsgo backend, `strict-boolean-expressions` `allowEnum`, automatic rule-listener typing — [v8.76.0 release](https://github.com/typescript-eslint/typescript-eslint/releases/tag/v8.76.0)
- 8.76.0 fixes touch `no-unsafe-class-instance-assignment` (recursion guard) and `no-unnecessary-type-assertion` (perf + generic-context false positives) — accuracy/perf fixes to existing detectors, no new rule — [v8.76.0 release](https://github.com/typescript-eslint/typescript-eslint/releases/tag/v8.76.0)

### Inferences
- **Verdict: WATCH / probe-only** — if typescript-eslint is ever used as a detector lane, the experimental tsrs backend is the December-relevant item; probe it under Node (subject to the same Bun-sync caveat as tsrs upstream, see tsrs section) before trusting its `no-unsafe-*` output on TS7 code.
- **Verdict: IGNORE** for changing current wave detectors: no new/changed rule in 8.75–8.76 alters unknown-parameters (1500) or typeof-residual (420) detection.

### Gaps
- Rule-by-rule diff beyond the two December release bodies (e.g. late-November 8.74.0/8.73.0) was out of the since-2026-12-01 window and not audited.

## Codemod tooling: ast-grep new versions, signature-narrowing/unknown-elimination entrants

### Takeaway
ast-grep 0.51.4 (2026-12-12) is a fixes-only release (rule-file limits lifted, outline fixes); npm search surfaced no new entrant that does signature narrowing or unknown-elimination — `codemod` 2.2.1 and jscodeshift 17.4.1 moved in December but show no such capability.

### Cited Findings
- npm `latest` for `@ast-grep/cli` and `@ast-grep/napi` = 0.51.4 (2026-12-12) — [npm registry: @ast-grep/cli](https://registry.npmjs.org/@ast-grep/cli)
- 0.51.4 body highlights: lift node/event limits for rule files, export forwarded param captures, check every child of repeated `has`/`inside` fields, Go/Rust/Python outline fixes, nested snapshot dirs — no new TS matching feature — [ast-grep 0.51.4 release](https://github.com/ast-grep/ast-grep/releases/tag/0.51.4)
- npm search (2026-12-16) for "signature narrowing codemod typescript" / "typescript codemod unknown type" returns no type-narrowing tool; nearest December movers are `codemod` 2.2.1 (2026-12-11, "Codemod platform for semantic code transformations"), `jscodeshift` 17.4.1 (2026-12-07), `@storybook/codemod` 10.6.10 (2026-12-01, Storybook-scoped), and a formatting-only `@zgeoff/format-codemod` 0.4.2 (2026-12-15) — [npm search: signature narrowing](https://registry.npmjs.org/-/v1/search?text=signature%20narrowing%20codemod%20typescript); [npm registry: jscodeshift](https://registry.npmjs.org/jscodeshift); [npm registry: codemod](https://registry.npmjs.org/codemod)

### Inferences
- **Verdict: APPLY NOW (trivial)** for an ast-grep bump if pinned below 0.51.4 — the rule-file limit lift removes a class of silent-truncation failures in coordinator lanes; probe by re-running one existing wave's rules and diffing match counts.
- **Verdict: IGNORE** the December "codemod" platform/jscodeshift releases as unknown-elimination entrants — no evidence in registry metadata of semantic type-narrowing capability; our unstable-AST splice + producer-type narrowing remains the only proven mechanic in this niche.

### Gaps
- npm keyword search is a weak discovery method; a GitHub-topic search for brand-new signature-narrowing codemods was not completed (search API rate-limited). The `codemod` platform's actual TS capabilities were not evaluated beyond registry description.

## TypeScript itself: 7.1 status/ETA, stable API shape, 6.x maintenance

### Takeaway
7.1 is feature-complete RC (7.1.1-rc, 2026-12-04) with stable announced for "the next two weeks" from Dec 4 — i.e. imminent but **not shipped** as of 2026-12-16 (npm `latest` is still 7.0.2). The 7.1 API (`typescript/sync`, `/ast`, snapshots, content mappers) is now documented as the real API surface. No 6.x maintenance release since April.

### Cited Findings
- npm `latest` = 7.0.2 (2026-07-08); `rc` tag = 7.1.1-rc (2026-12-04); `beta` = 7.1.0-beta (2026-10-20); `next` = daily 7.2.0-dev builds through 2026-12-15 — [npm registry: typescript](https://registry.npmjs.org/typescript)
- GitHub `v7.1-rc` release (2026-12-04, prerelease) points to the 7.1.1-rc npm version and the announcement post — [TypeScript v7.1-rc](https://github.com/microsoft/TypeScript/releases/tag/v7.1-rc)
- Announcement states 7.1 is feature-complete and "we anticipate very few changes apart from critical bug fixes ahead of the stable release in the next two weeks" (2026-12-04) — [Announcing TypeScript 7.1 RC](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-rc/)
- The 7.1 API is presented as organized entry points: `typescript/sync`, `typescript/async`, `typescript/fs`, `typescript/ast`, `typescript/ast/is`, `typescript/ast/factory`, and experimental `typescript/wasm`, with Disposable `API`/`Program`/`Snapshot` objects and layered virtual filesystems — [Announcing TypeScript 7.1 RC](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-rc/)
- New in 7.1: content mappers (`--runExternalCode`), import attributes in ambient modules, source-phase imports, `--target es2026`, `--disableDynamicImportExtensionRewriting`, plus large perf gains vs 7.0 (e.g. mui-docs 19.1s → 8.77s, vscode memory −26.6%) — [Announcing TypeScript 7.1 RC](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-rc/)
- Behavioral change to note for burn-down tiers: stricter checks for distributive conditional types (distributed type parameters lose non-distributed constraint relations) — [Announcing TypeScript 7.1 RC](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-rc/)
- 6.x line ends at 6.0.3 (2026-04-16) in npm metadata — no 6.x maintenance release in the December window — [npm registry: typescript](https://registry.npmjs.org/typescript)

### Inferences
- **Verdict: WATCH (stable imminent)** — do not re-pin to 7.1 until the stable tag lands; the RC-to-stable delta is promised to be critical-fixes-only, so a post-stable re-probe is cheap.
- **Verdict: APPLY NOW as an isolated probe only** — install `typescript@7.1.1-rc` in a scratch worktree and diff (a) the `typescript/sync`+`typescript/ast` surface our splice waves use against the documented 7.1 API, and (b) new distributive-conditional errors against the typeof/dictionary tiers, since that stricter check can move counts by itself.
- Split-brain persists: TS 6.0.3-era JS-API tools (ts-morph) vs TS7-native tools (tsrs/oxlint-tsgolint) — no December release narrows the gap.

### Gaps
- The "next two weeks" ETA is an announcement, not a dated commitment; as of 2026-12-16 no stable 7.1 exists on npm or GitHub.
- Whether the `typescript/ast` surface in 7.1.1-rc is byte-identical to 7.0.2's unstable subpath was not diffed here — that is exactly the proposed local probe.
