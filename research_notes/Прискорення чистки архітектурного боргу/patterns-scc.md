# Patterns and Tools for Dissolving a Large Import SCC (75 modules, host-state hub)

UA-резюме: найнадійніший вимірювальний інструмент — dependency-cruiser 18.9.1 (SCC/circular через `circular`+`viaOnly`, метрики Ca/Ce/I, baseline/`--ignore-known` для shrink-only контролю); oxlint `import/no-cycle` (1.98.0) придатний лише як швидкий per-file гейт (`maxDepth=Infinity` за замовчуванням, `ignoreTypes=true`), а не як міра SCC. Послідовність strangler-винесень: спочатку baseline, потім групами за парою (імпортер → модуль-джерело), рухаючи чисті value-визначення з Ce=0 у `contracts/`-листя за спаданням Ca, перемірюючи SCC після кожного сегмента. ts-morph 28.0.0 дає move/rename/organizeImports-примітиви, але готового move-definition codemod у документації не знайдено. Питання 5: надійних опублікованих чисел із Shopify/Airbnb/Microsoft не знайдено — див. Gaps.

Context assumed (from assignment, not independently re-measured): Bun/TS monorepo; 75-module SCC centered on `src/host-state.ts` ↔ `src/orchestration/mastra-session-ledger.ts`; 50 unique cycle edges, zero fully type-only edges; oxlint import/no-cycle reports 47. Tool versions below are npm `latest` as fetched 2026-12-15: dependency-cruiser 18.9.1, madge 8.0.0, oxlint 1.98.0, ts-morph 28.0.0 — [dependency-cruiser npm](https://registry.npmjs.org/dependency-cruiser/latest); [madge npm](https://registry.npmjs.org/madge/latest); [oxlint npm](https://registry.npmjs.org/oxlint/latest); [ts-morph npm](https://registry.npmjs.org/ts-morph/latest).

## Definition-move strangler sequencing: ordering extractions to shrink SCCs

### Takeaway
Sequence by (importer → source-module) edge groups, not by individual symbols: move pure, high-Ca value definitions whose extracted leaf has Ce≈0 into `contracts/`, and re-measure SCC size/edge count after each segment — an SCC edge disappears only when the last value binding between a module pair is repointed.

### Cited Findings
- Fowler's Strangler Fig: gradual replacement via seams — "identifying seams that we can insert into the system to allow it to be split", extracting small components first so risk stays low and value arrives early; transitional architecture that "will go away once the modernization is complete" is acceptable — [Strangler Fig Application, Martin Fowler](https://martinfowler.com/bliki/StranglerFigApplication.html).
- Package metrics (Martin, *Agile Software Development*, 2002): afferent coupling Ca = classes/packages depending on this package; efferent coupling Ce = outgoing dependencies; Instability I = Ce/(Ce+Ca), I=0 wholly stable, I=1 wholly unstable; Abstractness A = abstract/total classes; Distance from main sequence D = |A+I−1| — [Software package metrics](https://en.wikipedia.org/wiki/Software_package_metrics).
- dependency-cruiser implements the Stable Dependencies Principle directly: rule attribute `moreUnstable` matches when a dependency has higher Instability than its dependent, defined as `#dependencies / (#dependents + #dependencies)`, citing Robert C. Martin — [dependency-cruiser rules reference](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- dependency-cruiser metrics reporter emits per-module and per-folder Ca, Ce, I (%), N, size and top-level-statement counts — [dependency-cruiser CLI docs (`--metrics`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md).
- ESM cyclic-import hazard: imports are hoisted/live bindings and "with cyclic imports, an imported module may not have finished evaluating, so an imported binding may still be uninitialized" — [MDN: import statement](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/import).
- Moving a function between classes/modules is Fowler's *Move Function* refactoring (alias Move Method) — [Refactoring catalog: Move Function](https://refactoring.com/catalog/moveFunction.html).

### Inferences
- Ranking rule for next segment: score each candidate definition by (1) number of distinct importers inside the SCC (Ca-like), (2) whether its transitive imports after extraction are only already-leaf modules/types (Ce≈0), (3) whether it reads mutable god-module state or performs top-level side effects at import time (disqualifier — TDZ/live-binding risk per MDN), (4) whether it completes an edge cut: group all symbols flowing importer→source (e.g. all `host-state → ledger` bindings) and move the whole group in one segment, since partial moves leave the graph edge — and thus SCC membership — intact.
- `completedSourceJournalObservationMatches`-style shared predicates qualify early *iff* they are pure functions of their arguments/types; a `const` arrow function or class evaluated at module init is riskier mid-cycle than a hoisted `function` declaration.
- Target leaf profile: I→0, Ca high, Ce→0, A high (interfaces/types) — on/near the main sequence (D→0); orchestration modules should remain *more* unstable than the contracts they depend on (SDP, enforceable via `moreUnstable`).
- Re-measure after every segment with a fixed script: SCC node count, intra-SCC edge count, oxlint violation count, dependency-cruiser circular-violation count (baseline shrink-only — see Q2). If SCC size is flat while edge count falls, continue; if a new leaf acquires an import back into the SCC, the segment re-formed the cycle — revert that leaf's imports to types-only or split further.

### Gaps
- No published, citable playbook was found that prescribes an exact ordering algorithm (e.g. "move highest-Ca definitions first") with before/after SCC numbers for TypeScript monorepos; the sequencing above is inferred from SDP/package metrics plus the assignment's own edge data.
- No reliable source found quantifying initialization-order failures specifically under Bun's ESM loader during definition moves.

## Measurement tooling: dependency-cruiser, Madge, Nx graph, oxlint no-cycle

### Takeaway
Use dependency-cruiser as the SCC/measurement oracle (circular rules, Ca/Ce/I metrics, baseline shrink-only), oxlint no-cycle only as a fast regression gate, Madge as a quick circular/orphan check, and Nx graph only for project-level (not module-level) boundaries.

### Cited Findings
- dependency-cruiser 18.9.1 (npm latest, fetched 2026-12-15) declares `engines.node: ^22||^24||>=26` — [dependency-cruiser npm metadata](https://registry.npmjs.org/dependency-cruiser/latest).
- Circular detection: `to: { circular: true }`, restrictable with `via` (some modules in cycle) / `viaOnly` (all modules), including `dependencyTypesNot: ['type-only']` to flag only runtime cycles — [dependency-cruiser rules reference (`circular`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- Known-cycle management: `--baseline` writes `.dependency-cruiser-known-violations.json` (new/same/stale summary; `--baseline-mode shrink-only` only removes), and `--ignore-known` lowers known violations to ignored severity so new violations surface — [dependency-cruiser CLI docs (`--baseline`, `--ignore-known`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md).
- `--init` preset includes `no-circular`, `no-orphans`, `not-to-unresolvable`, `not-to-dev-dep`, `not-to-test`/`not-to-spec` — [dependency-cruiser CLI docs (`--init` table)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md).
- Orphan detection requires cruising folders/globs, not a single entry file, and orphan rules ignore the `to` part — [dependency-cruiser rules reference (`orphan`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- `tsPreCompilationDeps` `"specify"` enables `preCompilationOnly` and `type-only` dependency typing for TS sources — [dependency-cruiser rules reference (`preCompilationOnly`, `dependencyTypes`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- Path regexes are internally forward-slash normalized "to make sure rules you specify run on all platforms", and glob CLI args should be quoted so the shell does not expand them differently per environment — [dependency-cruiser rules reference (`path specials`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md); [dependency-cruiser CLI docs ( quoted globs)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md).
- Folder-scoped `circular`/`moreUnstable` rules exist (scope: "folder") for detecting cycles between folders even when no module-level cycle exists — [dependency-cruiser rules reference (`scope`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- Madge 8.0.0 API: `.circular()`, `.circularGraph()` (only circular deps), `.orphans()`, `.leaves()`, `.depends()` — [Madge README (API)](https://github.com/pahen/madge/blob/master/README.md); its npm metadata shows `engines.node >=18` and optional peer `typescript ^5.4.4` — [madge npm metadata](https://registry.npmjs.org/madge/latest).
- Madge TS handling needs `tsConfig` (plus `webpackConfig` for aliased JS/TS mixes) and offers `skipTypeImports` detective options for TS/ES6 — [Madge README (Configuration / FAQ)](https://github.com/pahen/madge/blob/master/README.md).
- Madge on Windows: Graphviz may not be on PATH after install; add `%Graphviz_folder%/bin` manually (image output only) — [Madge README (FAQ: EPIPE on Windows)](https://github.com/pahen/madge/blob/master/README.md).
- Oxlint 1.98.0 (npm latest) declares `engines.node: ^20.19.0 || >=22.12.0` — [oxlint npm metadata](https://registry.npmjs.org/oxlint/latest).
- Oxlint `import/no-cycle`: options `maxDepth` (integer, default `Infinity`), `ignoreTypes` (boolean, default `true`), `ignoreExternal` (default `false`), `allowUnsafeDynamicCyclicDependency` (default `false`); rule added in v0.0.13 — [Oxc docs: import/no-cycle](https://oxc.rs/docs/guide/usage/linter/rules/import/no-cycle).
- Upstream eslint-plugin-import `no-cycle` likewise ignores type-only imports, supports `maxDepth`/`ignoreExternal`/`disableScc` (SCC pre-processing optimisation), and warns the rule is comparatively expensive — [eslint-plugin-import: no-cycle](https://raw.githubusercontent.com/import-js/eslint-plugin-import/main/docs/rules/no-cycle.md).
- Nx module boundaries are project/tag-based (`depConstraints` with `sourceTag`/`onlyDependOnLibsWithTags`), enforced via ESLint rule, an *experimental* Oxlint JS-plugin, or the language-agnostic Conformance rule over the Nx graph — [Nx: Enforce Module Boundaries](https://nx.dev/features/enforce-module-boundaries).

### Inferences
- **Before/after SCC measurement:** dependency-cruiser JSON output (`--output-type json`) fed to a small Tarjan-SCC script is the most reliable oracle: it resolves TS paths, distinguishes `type-only` edges, and supports baseline shrink-only so a segment can be proven not to regress. Oxlint's 47 is a per-file report count (each file on a cycle is reported), not an SCC size — expect it to disagree with the 75-node/50-edge measurement; `maxDepth < Infinity` would *hide* deep cycles and must stay unset during measurement.
- **Bun friction (inference, not documented support):** dependency-cruiser 18.9.1 and oxlint 1.98.0 declare Node engines, not Bun; no Bun-support claim appears in the fetched metadata/docs. Expect to run measurement via Node (`bunx`/`npx` semantics unverified) — treat Bun compatibility as unproven until smoked on the pinned Bun 1.4.4 host.
- **Config snippet worth stealing (adapted from cited rules):**

```js
// .dependency-cruiser.mjs (sketch — rule shapes per rules-reference)
export default {
  extends: "dependency-cruiser/configs/recommended",
  forbidden: [
    { name: "no-circular-runtime", severity: "error", from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ["type-only"] } } },
    { name: "contracts-are-leaves", severity: "error",
      from: { path: "^src/contracts/" },
      to: { path: "^src/(orchestration|host-state)" } },
    { name: "sdp", severity: "error", from: {}, to: { moreUnstable: true } },
    { name: "no-orphans", severity: "warn", from: { orphan: true }, to: {} },
  ],
  options: {
    tsPreCompilationDeps: "specify",
    tsConfig: { fileName: "tsconfig.json" },
    doNotFollow: { path: "node_modules" },
  },
};
```
Rule shapes (`circular`+`viaOnly.dependencyTypesNot`, `moreUnstable`, `orphan`, `tsPreCompilationDeps`) are documented at [dependency-cruiser rules reference](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md); the contracts/orchestration paths are this project's adaptation.

- **Oxlint as gate only:** `{ "plugins": ["import"], "rules": { "import/no-cycle": ["error", { "maxDepth": "∞" }] } }` — shape from [Oxc docs: import/no-cycle](https://oxc.rs/docs/guide/usage/linter/rules/import/no-cycle); keep defaults (`ignoreTypes: true`) since the campaign already established zero type-only edges.

### Gaps
- No fetched source documents dependency-cruiser or Madge running under Bun; Bun/Windows behaviour beyond the quoted-glob and Graphviz notes above is unverified.
- Nx graph granularity is project-level in the fetched docs; no source was found giving module-level SCC metrics from Nx — Nx appears unsuitable as the SCC oracle (but fine for Q4 boundary enforcement).
- `configs/recommended.json` path 404'd in this fetch (repo layout may differ); the `--init` table in CLI docs is the verified preset summary instead.

## Codemod assistance for definition moves (ts-morph)

### Takeaway
ts-morph provides the primitives (whole-file move with automatic specifier rewriting, rename, organizeImports, fixMissingImports) but no documented turnkey "move this symbol to a new file and repoint all importers" codemod — the move-definition workflow must be composed and guarded manually.

### Cited Findings
- ts-morph 28.0.0 is "TypeScript compiler wrapper for static analysis and code manipulation" (npm latest fetched 2026-12-15) — [ts-morph npm metadata](https://registry.npmjs.org/ts-morph/latest); its homepage states it "wraps the TypeScript compiler API" for setup/navigation/manipulation — [ts-morph homepage](https://ts-morph.com/).
- `SourceFile.move()`/`moveImmediately()` "will automatically update the module specifiers of the relative import and export declarations in the moving file and … in other files to point to the new location" — [ts-morph: Source Files (Move)](https://ts-morph.com/details/source-files).
- `copy()` similarly auto-updates relative import/export specifiers in the copied file — [ts-morph: Source Files (Copy)](https://ts-morph.com/details/source-files).
- Referencing/referenced file discovery: `getReferencingSourceFiles()`, `getReferencingNodesInOtherSourceFiles()`, `getReferencedSourceFiles()`, `getRelativePathAsModuleSpecifierTo()` — [ts-morph: Source Files](https://ts-morph.com/details/source-files).
- Code fixes available: `organizeImports()`, `fixMissingImports()`, `fixUnusedIdentifiers()`; organize/fix-unused "forget all previously navigated nodes" so should be first/last action per file — [ts-morph: Source Files (Code Fixes)](https://ts-morph.com/details/source-files); [ts-morph: Manipulation](https://ts-morph.com/manipulation/).
- Deferred save: moves/copies/deletes propagate to disk only on `project.save()` (recommended so a failing script leaves no halfway state); `*Immediately` variants write synchronously — [ts-morph: Manipulation (Saving Changes)](https://ts-morph.com/manipulation/).
- Text-level edits (`insertText`/`replaceText`) forget previously navigated descendant nodes — renavigation required — [ts-morph: Manipulation](https://ts-morph.com/manipulation/).

### Inferences
- Workable codemod composition per segment: (1) create leaf file under `src/contracts/` with the moved definition text (via structures/`addStatements`), (2) delete the definition from the source module, (3) for each referencing file (via `getReferencingNodesInOtherSourceFiles`) rewrite the named import to the leaf specifier (computed with `getRelativePathAsModuleSpecifierTo`), (4) run `fixMissingImports()` + `organizeImports()` per file, (5) `project.save()` once, (6) typecheck + dependency-cruiser baseline shrink-only as the acceptance gate.
- Pitfalls to guard: barrel/re-export chains (`export { x } from './ledger'`) silently preserve the old edge — codemod must rewrite `ExportDeclaration` specifiers too, not just `ImportDeclaration`; re-exporting from the old module "for compatibility" keeps the SCC edge alive and should be treated as unfinished segment work (final-state-only policy in sidecar forbids long-lived legacy paths); name collisions after repointing (two symbols named alike from different leaves) surface only at typecheck.
- Windows path handling: compute specifiers through ts-morph's relative-path helpers rather than string surgery to avoid backslash specifiers.

### Gaps
- No published ts-morph "move symbol/definition" playbook or recipe was found in fetched sources — the workflow above is composed from documented primitives, not sourced as a whole.
- ts-morph's docs were not fetched for a dedicated move-definition API; absence here is "not found in fetched pages", not proof of nonexistence (site warns docs lag features — [ts-morph homepage](https://ts-morph.com/)).

## Layering target architectures for agent/CLI frameworks

### Takeaway
Target: `contracts/` leaves (stable, abstract) ← config boundaries ← orchestration ← `bin/` entrypoints, enforced redundantly by dependency-cruiser path rules (module level) and Nx `depConstraints`/ESLint zones (project level) — with barrel files banned as cycle knots.

### Cited Findings
- Nx: tag projects (`scope:shared`, `scope:admin`, `scope:client`), then `depConstraints: [{ sourceTag, onlyDependOnLibsWithTags }]`; untagged projects cannot depend on any tagged project by default — [Nx: Enforce Module Boundaries](https://nx.dev/features/enforce-module-boundaries).
- Nx Oxlint integration exists via `@nx/oxlint/boundaries-plugin`, explicitly flagged: "Module boundaries on Oxlint depend on the Oxlint JavaScript plugin API… can change in any release" (Experimental) — [Nx: Enforce Module Boundaries (Oxlint tab)](https://nx.dev/features/enforce-module-boundaries).
- ESLint `import/no-restricted-paths`: zones with `target`/`from`/`except`/`message`; `from` is matched against the *resolved* path, not the literal specifier — [eslint-plugin-import: no-restricted-paths](https://raw.githubusercontent.com/import-js/eslint-plugin-import/main/docs/rules/no-restricted-paths.md).
- dependency-cruiser group matching (`$1` capture) forbids inter-folder dependencies while allowing intra-folder ones, e.g. peer business components — [dependency-cruiser rules reference (group matching / `no-inter-ubc`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- `ancestor: true` forbids importing from folders above the importer — [dependency-cruiser rules reference (`ancestor`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- Barrel files as cycle "knots": the rules reference shows excluding known barrel `index.ts` files via `via.pathNot` with a warn-level exception rule, and recommends the `--ignore-known` mechanism instead for known knots — [dependency-cruiser rules reference (`via` knot example)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- SDP enforcement at folder scope is supported for `moreUnstable`/`circular`/`path` (post-11.7.0 note) — [dependency-cruiser rules reference (`scope`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- Package metrics: "Package dependency cycles are reported along with the hierarchical paths of packages participating in package dependency cycles" (Martin 2002) — [Software package metrics](https://en.wikipedia.org/wiki/Software_package_metrics).

### Inferences
- Concrete layering for this repo (adaptation): `src/contracts/**` may import only `src/contracts/**` and node builtins; `src/config*` boundaries import contracts only; `src/orchestration/**` imports contracts + config, never `bin/`; `bin/**` imports orchestration/contracts, is imported by nothing. Express in three redundant layers: (1) dependency-cruiser forbidden rules (module-level, catches same-package cycles Nx cannot see), (2) ESLint `no-restricted-paths` zones or Nx `depConstraints` with tags `layer:contracts|config|orchestration|bin` (project-level, if/when packages are split), (3) oxlint `import/no-cycle` as fast gate.
- Barrel ban: forbid `index.ts` re-export barrels inside `orchestration/` via a depcruise rule on `path: "index\\.ts$"` + `dependencyTypes: ["export"]`, since barrels are the documented cycle-knot pattern — direct file imports in contracts consumers instead.
- Nx snippet (adapted from Nx docs shape): `depConstraints: [{sourceTag:"layer:contracts", onlyDependOnLibsWithTags:["layer:contracts"]}, {sourceTag:"layer:orchestration", onlyDependOnLibsWithTags:["layer:contracts","layer:config","layer:orchestration"]}, {sourceTag:"layer:bin", onlyDependOnLibsWithTags:["*"]}]` — constraint shape per [Nx docs](https://nx.dev/features/enforce-module-boundaries); tag values are this project's adaptation.

### Gaps
- No fetched source gives numeric evidence (module-size limits, cycle-count reductions) for a contracts←orchestration←bin layering in an agent/CLI framework specifically; the architecture is inferred from SDP + Nx/depcruise enforcement primitives.
- Whether this monorepo's packages map 1:1 to Nx projects (required for `depConstraints` to bite) was not inspected in this research scope.

## When strangler stalls: god-file splitting, port extraction, vertical-slice cuts

### Takeaway
When definition moves stop shrinking the SCC, split the god module by seams (Extract Class-style clusters), invert remaining cyclic pairs behind a contracts-layer port interface, and cut by vertical slice — each step still gated by the same baseline/measurement loop.

### Cited Findings
- Fowler: legacy systems "rarely exhibit" clear seams; work consists of "identifying seams that we can insert into the system to allow it to be split" and extracting individual business needs into new components; transitional architecture is justified by reduced risk and earlier value — [Strangler Fig Application](https://martinfowler.com/bliki/StranglerFigApplication.html).
- *Move Function* is the catalogued refactoring for relocating behaviour to the class/module that should own it — [Refactoring catalog: Move Function](https://refactoring.com/catalog/moveFunction.html).
- dependency-cruiser `moreUnstable` encodes Martin's stable dependencies principle ("depend in the direction of stability", I = Ce/(Ce+Ca)) — the formal basis for inverting a dependency so the stable side stops importing the unstable side — [dependency-cruiser rules reference (`moreUnstable`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- Package metrics list Dependency Inversion Principle as the method "to reduce coupling" (Martin 2002:127) — [Software package metrics](https://en.wikipedia.org/wiki/Software_package_metrics).
- dependency-cruiser `reachable` rules can prove a module is unreachable from entrypoints (dead-wood detection) — useful before deleting a slice — [dependency-cruiser rules reference (`reachable`)](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md).
- Madge `.leaves()`/`.orphans()` similarly surface no-dependency and no-dependent modules — [Madge README (API)](https://github.com/pahen/madge/blob/master/README.md).

### Inferences
- **Node-splitting order for `host-state.ts`:** cluster its top-level definitions by (a) pure predicates/constants → contracts leaves first (Q1), (b) stateful store/ledger operations → extracted module behind a port, (c) orchestration glue → stays last. Split along call-graph seams (functions that only call each other + shared types), not by file size.
- **Port extraction for cyclic pair (e.g. host-state ↔ ledger):** define `HostStateStore`/`SourceJournal` interface in `contracts/`; ledger depends on the interface (type-only edge to contracts, runtime edge gone); host-state (or a composition root in `bin/`) supplies the implementation. This converts a value cycle into a one-way dependency — the DIP move cited above. The interface must live in the leaf layer or the cycle merely relocates.
- **Vertical-slice cut:** pick one end-to-end behaviour (e.g. one recovery path) and extract its full chain (orchestration fn → ledger fn → types) into a slice module importing only contracts; delete the slice's code from the god modules in the same segment. Verify with `reachable` that no orphaned god-module remnants remain before calling the segment done.
- **Stall diagnostic:** if SCC size stops falling across two segments, the remaining cycle is likely stateful (mutual runtime calls, not shared definitions) — switch from definition moves to port extraction rather than ejecting more leaves that re-attach.

### Gaps
- **No reliable case studies with numbers were found** for Shopify, Airbnb, or Microsoft monorepo SCC/modularization refactors in fetched sources: general web search via DuckDuckGo returned a bot challenge, and Bing results were irrelevant; no primary engineering-blog numbers (SCC sizes, cycle counts before/after) could be cited. Anecdotes are therefore omitted rather than fabricated; report-writer should treat this question as answered by principle (Fowler/Martin) + tooling, not by industry case numbers.
- No fetched source quantifies god-file split ordering (e.g. Extract Class cluster metrics) for TypeScript; the ordering above is inference from seam/call-graph reasoning.
- Bun-specific initialization-order behaviour for circular ESM graphs was not found in fetched sources (MDN behaviour is spec-level, host-independent).
