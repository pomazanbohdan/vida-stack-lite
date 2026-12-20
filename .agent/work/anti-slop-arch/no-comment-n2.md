# N2 — Architectural inventory: `@ts-expect-error` suppression and SAFETY type assertions

Wave: **N2** (no-comments direction, plan `reports/Прискорення чистки архітектурного боргу.md` § "Стратегія v5").
Base: `chore/no-comment-n2-inventory` @ `0936e0b94`. Scope: `packages/agent/{src,bin,tests,tooling}`.
All counts verified against current source (no source files modified; scratch typecheck edits reverted).

## 0. Verified baselines

| Metric | Verified value | Source |
| --- | --- | --- |
| `@ts-expect-error` occurrences | **48** in **8 files** | `grep -rn` over lint scope |
| `// SAFETY:` comments | **171** in **59 files** | `grep -rn` over lint scope |
| Non-const type assertion AST nodes | **180** nodes on **175** source lines | oxc-parser AST walk (see §B) |
| Assertions missing a SAFETY comment | **0** (all 180 correlated) | oxc-parser + rule-equivalent comment walk |
| Out-of-scope `require-safety-comment-for-type-assertion` baseline errors | **4** | `packages/agent/docs/research/bun-1.4.4-api` (see §B.0) |

Note on the 171-vs-180 gap: 5 source lines carry chained `as unknown as` double assertions (2 AST nodes each, 1 comment each), and 4 SAFETY comments each cover two adjacent assertion lines. The `anti-slop/require-safety-comment-for-type-assertion` rule (from `@aranlucas/oxlint-plugin-anti-slop@0.1.2`) flags every `TSAsExpression`/`TSTypeAssertion` except `as const`, and requires a `SAFETY:` comment before the assertion's owning statement; my walk replicates its owner-chain logic exactly.

## A. `@ts-expect-error` — 48 sites, grouped by fix pattern

### A.1 `MirrorContract` negative compile-time contracts — 44 sites (QUICK WIN, mechanical)

Files and counts:

- `packages/agent/tooling/crap-gate-boundary.ts` — 26 (lines 961, 980, 993, 1005, 1030, 1054, 1063, 1076, 1103, 1128, 1147, 1164, 1188, 1200, 1235, 1253, 1277, 1300, 1320, 1337, 1351, 1368, 1389, 1419, 1434, 1448)
- `packages/agent/tooling/coverage-cli-child-boundary.ts` — 13 (lines 1665, 1672, 1679, 1695, 1711, 1727, 1734, 1741, 1748, 1755, 1762, 1769, 1776)
- `packages/agent/src/config/runtime-code-rebind-boundary.ts` — 2 (lines 271, 287)
- `packages/agent/src/config/native-delivery-evidence-boundary.ts` — 2 (lines 837, 853)
- `packages/agent/src/config/execution-catalog.ts` — 1 (line 1036)

Why they exist: each site is a negative compile-time test pinning schema/mirror divergence — `type XRejectedContract = MirrorContract<SchemaRejectedX, XMirror>;` where `MirrorContract<Accepted extends Mirror, Mirror> = Accepted` requires `SchemaRejectedX` to be assignable to the mirror type. The rejected shape is *deliberately* malformed (wrong literal, wrong member type, missing required field), so the constraint fails and `@ts-expect-error` suppresses the expected error.

Empirical verification (performed in this worktree, then reverted): removing the comment and running the matching typecheck project surfaces exactly one error per site — all `TS2344` (constraint not satisfied), plus `TS2739`/`TS2741` (missing required properties) at `runtime-code-rebind-boundary.ts:287` and `coverage-cli-child-boundary.ts:1672/1695/1711/1727/1734/1741/1748/1755/1762/1769/1776`, and `TS4104` (readonly→mutable) at `crap-gate-boundary.ts:1448`. No other errors appear; the suppression is single-line and local.

Real fix (no suppression, no comment, same compile-time strength): replace each negative test with a non-diagnostic type-level assertion:

```ts
type NotAssignable<Rejected, Mirror> = [Rejected] extends [Mirror] ? false : true;
type Expect<T extends true> = T;
type CrapGateRejectedReceiptContract = Expect<NotAssignable<SchemaRejectedReceipt, FsSafeApplicabilityReceipt>>;
```

If the mirror is ever weakened so the rejected shape becomes assignable, `Expect<false>` fails the `extends true` constraint and the build breaks — identical guarantee to the current `@ts-expect-error` test, with zero comments and zero suppressions.

Classification: **quick win** — mechanical, low risk, no behavior change. Ownership: one agent per boundary file (disjoint).

### A.2 Malformed runtime-input test fixtures — 4 sites (MEDIUM)

- `packages/agent/tests/documentation-policy.test.ts:44` — `documentationRelativePath(17)`; underlying error `TS2345: Argument of type 'number' is not assignable to parameter of type 'string'`. The test exercises the public validator's runtime rejection of non-string input. No assertion-free path exists without either (a) one centralized, SAFETY-annotated cast in a shared test helper, or (b) a public API change making `documentationRelativePath` accept `unknown` at its boundary — flag (b) to the API owner; (a) is the N2-compatible route.
- `packages/agent/tests/product-config-adoption-v2.test.ts:153` — malformed `productModel` with an extra `extra: true` key; `TS2353: Object literal may only specify known properties`. Fix: move the malformed request fixtures into a typed `tests/fixtures` module exposing them as `unknown`, invoked through one shared helper (replaces two suppressions with one annotated boundary cast).
- `packages/agent/tests/product-config-adoption-v2.test.ts:157` — `projectMappings: ['one=one']`; `TS2353: 'projectMappings' does not exist in type 'ConsumerConfigurationRequestV2'`. Same fixture-module fix as :153.
- `packages/agent/tests/bun/historical-corrective-rebind.test.ts:2883` — `packetInput(receipt, { request: { action: { kind: 'configured_frontier' } } })`; `TS2322: Type '{ kind: "configured_frontier"; }' is not assignable to type 'DeliveredWorkContinuationAction'`. QUICK WIN: the test-local `packetInput` helper can widen its override parameter to `unknown` (test-local type, no public change), removing the suppression without any cast.

Classification: 1 quick win (historical-corrective-rebind), 3 medium (fixture-layer refactor; no public API change required if option (a) is taken).

**A total: 44 quick wins (mechanical), 1 quick win (test-local helper), 3 medium (fixture refactor). 0 deferred.**

## B. SAFETY comments and type assertions — 171 comments / 180 nodes / 175 lines, 59 files

Correlation result: **all 180 non-const assertion nodes have a correlated `SAFETY:` comment** (0 missing). 5 lines carry chained `as unknown as` double assertions (2 nodes each); 4 comments cover adjacent assertion pairs.

### B.0 Out-of-scope baseline — report separately

`packages/agent/docs/research/bun-1.4.4-api` (outside lint scope) has exactly **4** `require-safety-comment-for-type-assertion` errors, all `TSAsExpression` without SAFETY comments:

- `audit-catalog.ts:13`
- `generate-catalog.ts:194`
- `generate-catalog.ts:219`
- `generate-catalog.ts:410`

These are not in the N2 lint-scope workload, but per the no-comments policy they must **not** be "fixed" by adding SAFETY comments when the rule is removed from `oxlint.config.json`; they simply disappear with the rule.

### B.1 Clusters by subsystem (file:line samples, shape, invariant, replacement, risk/effort)

1. **Boundary JSON casts `as Record<string, CanonicalJsonValue>` — ~46 nodes.** `src/host-state.ts` ×18 (e.g., 1679, 2051-2052, 2649, 5147-5148, 6125, 6892, 7067, 7899, 10882, 11138, 11240, 12495, 14328, 14339, 17174, 21277), `bin/run.ts` ×7 (506, 1174, 1705, 2615, 2659, 6026, 8975), `src/governance/*` ×3 (edictum-boundary.ts:91, operation-policy.ts:50, policy-workflow.ts:211), `src/orchestration/*` ×9, `tooling/*` ×5, `tests/*` ×4. Invariant: parsed/validated JSON conforms to the canonical JSON contract. Replacement: the codebase already owns `isPlainRecord` (`src/contracts/canonical-json-core.ts:71`) and `parseJsonValue`/`requireRecord` helpers — most sites narrow with existing guards; several are dead casts, mechanically removable. Risk: low–medium; `src/host-state.ts` is the single largest file — assign exactly one owner.
2. **`as CanonicalJsonValue` after `JSON.parse` — ~14 nodes.** `bin/reconcile-synthesis-qualification.ts` (591, 623), `bin/repair-research-records.ts:177`, `src/orchestration/admitted-development-packet.ts` (1257, 1314), `src/orchestration/mastra-session-bridge.ts:888`, `src/orchestration/observed-research-activation.ts:127`, `src/orchestration/observed-synthesis-result.ts:149`, `tooling/lint-hash-baseline.ts` (190, 252). Replacement: schema-derived types already exported by boundary modules (e.g., `CliPreparedActionRequestProof`, `CliChildLaunchProof` in `tooling/coverage-cli-child-boundary.ts`) or `parseJsonValue` at the boundary. Quick win where a typed parser exists; medium where the shape is ad-hoc.
3. **Test `spyOn(...).mockImplementation` casts — ~9 nodes.** `tests/bun/host-state.test.ts` (12673, 12734), `tests/release-retarget-state.test.ts` (2564, 5781, 5857, 5907, 7001, 7172, 9700). Invariant: mock signature compatibility. Replacement: the mocks already use `Parameters<typeof fsFn>`; the outer cast can be dropped by typing the mock's return through a shared typed stub helper. Quick win, low risk.
4. **Test `err as { message?; code? }` — ~14 nodes.** All `tests/research-journal-*-differential.test.ts` files (e.g., activation:54, binding:38, common-bindings:16, completeness:36, external:41, instruction-entry:105, instruction-registry:84, ready-trace:36, recommendation:31, record-activation:47, record-plan:70, result-record:25, sources:26, synthesis-record:27, write-plan:64). Replacement: one shared typed `JournalTestError` interface plus a single `getErrorCode(e)` test helper (or `instanceof`/property narrowing). Quick win, low risk — mechanical, one helper, ~14 files.
5. **Test fixture mutation casts `body as JsonRecord` / `row as JsonRecord` — ~20 nodes.** `tests/research-journal-common-bindings-differential.test.ts` (147, 156, 164, 228, 234), `completeness` (189, 195, 255, 261), `external` (181, 187, 247, 253, 527, 529), `ready-trace` (189, 195, 255, 261), `recommendation` (164, 170, 240, 246, 349, 360, 371, 396, 533), `record-activation` (74, 197, 203), `sources` (174, 180). Invariant: mutated fixture still satisfies the journal record schema. Replacement: typed fixture builders constructing the mutated record via `satisfies JsonRecord` or a typed builder, instead of cast-mutate. Medium effort, medium risk — touches ~10 test files that N1 also removes comments from; serialize after N1.
6. **Chained `as unknown as` double assertions — 5 sites.** `tests/host-persisted-row-differential.test.ts:265`, `tests/repair-cli-behavior.test.ts:1061`, `tests/research-journal-instruction-entry-differential.test.ts:87`, `tests/research-journal-result-record-differential.test.ts:201`, `tests/research-journal-synthesis-record-differential.test.ts:184`. Invariant: deliberate invalid fixture for runtime validators (the only TS-legal route past a strict union, per the adjacent `oxlint-disable` comments). Replacement: typed invalid-fixture factory returning `unknown` through one centrally annotated boundary, or move fixtures to a typed `tests/fixtures` module. **Not mechanically eliminable** — requires a fixture-layer refactor. Medium risk.
7. **Tooling dynamic-import / telemetry casts — ~10 nodes.** `tooling/profile-workload.ts` (31, 35, 46, 50 — dynamic `import()` cannot be typed without one cast; centralize in one helper), `tooling/crap-gate.ts` (390, 392), `tooling/coverage-cli-sql-join.ts` (680, 684), `tooling/mutation-command-runner.ts` (328, 466, 805), `tooling/contour-progress.ts` (486, 1599), `tooling/coverage-cli-child.ts` (1668, 1669), `tooling/quality-final.ts` (111, 292, 417), `tooling/quality-git-snapshot.ts` (239, 288). Replacement: schema-derived proof types from `coverage-cli-child-boundary.ts`; `isPlainRecord`-based narrowing; one centralized dynamic-import helper. Medium.
8. **src/config indexed-access / intersection casts — ~8 nodes.** `src/config/execution-catalog.ts:837` (`captured as CanonicalJsonObject & CatalogEnvelope`), `src/config/execution-routing.ts:299` (`entry as CatalogEntryBySingularKind[K]` — likely a dead cast given the typed index signature; verify and remove), `src/config/runtime-config-rebind-boundary.ts` (636, 976), `src/research-decision.ts:1948`, `src/research-journal-contract.ts` (146, 3229, 3655). Replacement: discriminated-union narrowing, `keyof`-constrained indexed access; dead casts removed. Quick wins after verification.

**Honest eliminability totals (180 nodes):** ~55 mechanically eliminable (dead casts, spyOn, err-shape); ~70 require narrowing-guard/schema replacement (medium); ~20 require fixture/boundary refactor (medium, serialize after N1); ~25 impossible without a public type change or one centralized annotated cast (documentation-policy test, dynamic `import()`) — flag to owners, do not suppress.

## C. Concrete N2 wave breakdown (ownership disjoint — parallel agents, separate worktrees)

Ordering per plan: N0 → N1 → **parallel N2/N3/N4** → N5. N2 must not start on a file before its N1 comment-removal lane has landed (N1 excludes functional markers — `@ts-expect-error`, `SAFETY:`, disable directives — so no line-level conflict, but surrounding descriptive comments in the same files are N1-owned).

| Wave ID | Files (ownership) | Sites to remove | Validation | Risk | Notes |
| --- | --- | --- | --- | --- | --- |
| **N2-A1** | `tooling/crap-gate-boundary.ts`, `tooling/coverage-cli-child-boundary.ts` | 39 `@ts-expect-error` | `bun check --no-script --project tooling/tsconfig.json --no-pretty`; targeted `bun test` for gate/coverage suites | Low | Mechanical `Expect<NotAssignable<...>>` replacement; no behavior change |
| **N2-A2** | `src/config/runtime-code-rebind-boundary.ts`, `src/config/native-delivery-evidence-boundary.ts`, `src/config/execution-catalog.ts`, `tests/documentation-policy.test.ts`, `tests/product-config-adoption-v2.test.ts`, `tests/bun/historical-corrective-rebind.test.ts` | 5 + 4 `@ts-expect-error` | `tsconfig.json` + `tests/tsconfig.json` typechecks; targeted tests (documentation-policy, product-config-adoption, historical-corrective-rebind) | Low–Medium | 3 fixture sites need the typed-fixture-module decision; `documentation-policy.test.ts:44` needs owner decision (centralized cast vs public `unknown` boundary) |
| **N2-B1** | `src/host-state.ts`, `src/orchestration/*` | 31 assertion nodes (+ their 27 SAFETY comments) | host-state and orchestration targeted tests; `tsconfig.json` typecheck | Medium | Largest single file (`src/host-state.ts`, 18 nodes). **Check `t3_thread_list` for active warning lanes touching host-state tests before scheduling** — per plan, N1 waits for those lanes |
| **N2-B2** | `tests/research-journal-*-differential.test.ts` (all 13 files) | ~45 assertion nodes (+ ~40 SAFETY comments) | journal differential test suite; `tests/tsconfig.json` typecheck | Medium | Serialize after N1 (same files lose descriptive comments); err-shape + fixture-mutation clusters are mechanical once the shared helper exists |
| **N2-B3** | `tests/run-entrypoint.test.ts`, `tests/run-entrypoint-mutation.test.ts`, `tests/release-retarget-state.test.ts`, `tests/retarget-handoff-verifier.test.ts`, `tests/host-persisted-row-differential.test.ts`, `tests/repair-cli-behavior.test.ts` | ~40 assertion nodes (+ ~35 SAFETY comments) | run-entrypoint, retarget, repair-CLI targeted tests; `tests/tsconfig.json` typecheck | Medium | Includes the 5 chained `as unknown as` sites (fixture-layer refactor) and 9 spyOn mocks |
| **N2-B4** | `bin/*` (5 files), `tooling/*` non-boundary (8 files), `src/config/execution-routing.ts`, `src/governance/*`, `src/research-decision.ts`, `src/research-journal-contract.ts` | ~36 assertion nodes (+ ~34 SAFETY comments) | bin/tooling typechecks; targeted CLI/governance tests | Medium | Dead-cast removals and `isPlainRecord` narrowing; dynamic-import centralization |
| **N2-CONFIG** | `packages/agent/oxlint.config.json`, `packages/agent/lint-hash-baseline.json` | rule removal + `ban-ts-comment` tightening | `lint:oxlint:pinned`, `lint:anti-slop:pinned` | Low | **Coordinator-only** (baseline regeneration is coordinator-owned per `f06b1a298`). Run after all N2-A/N2-B waves land: remove `anti-slop/require-safety-comment-for-type-assertion`; set `typescript/ban-ts-comment` `ts-expect-error: true` (forbid, not allow-with-description) |

Cross-wave overlaps to respect:
- **N1** (all descriptive comments) touches every N2 file; N2 lines are excluded from N1, but N2 should schedule after N1 on shared files (especially `tests/research-journal-*`, `tests/bun/host-state.test.ts`, `src/host-state.ts`).
- **N3** (377 inline disables, 48 files) overlaps the same test files; per the plan, N3 and the v4 unknown-params/dictionary/typeof waves should be co-scheduled by file owner to avoid double work.
- The 4 out-of-scope `require-safety-comment-for-type-assertion` errors in `packages/agent/docs/research/bun-1.4.4-api` are not N2 work; they vanish with the N2-CONFIG rule removal.

## Evidence appendix

- AST inventory script: `.agent/work/anti-slop-arch/scratch/inventory-assertions.mjs` (oxc-parser 0.161.0; replicates the `anti-slop/require-safety-comment-for-type-assertion` owner-chain and `as const` exclusion logic).
- Full assertion detail (180 rows): `.agent/work/anti-slop-arch/scratch/assertions-detail.txt`.
- Empirical typecheck runs (comments removed, then reverted; workspace clean): `tsconfig.json`, `tests/tsconfig.json`, `tooling/tsconfig.json`.