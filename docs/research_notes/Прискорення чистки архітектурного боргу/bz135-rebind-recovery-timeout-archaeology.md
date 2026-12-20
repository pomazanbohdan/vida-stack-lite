# bz135 — runtime-config-rebind recovery-test timeout archaeology (research lane)

Lane B-E20bz135 — research-only lane; zero committed source edits (scratch instrumentation reverted, verified by `git status`).
Status: COMPLETE (2026-12-17). Host: Windows x64, Bun 1.4.5, quiet machine, worktree at current main `f87f78da7`.
Note: worktree lacked `node_modules`; measurements ran against a temporary junction to the main checkout's identical
lockfile tree (`packages/agent/bun.lock` md5-identical), removed after measurement. No baseline/suppression changes.

## 0. Objective and verdict

Two tests in `packages/agent/tests/runtime-config-rebind.test.ts` are budget-tight on this host:

1. `'internal recovery FAIL settles only its review and preserves original rights'` (L635–664) — deterministic
   timeout at ~33–35 s against its own 30 s budget at every commit examined (`fad99f140`..`f87f78da7`); pre-existing.
2. `'public recovery review retains UNKNOWN when original-context custody is lost or current Source goes stale'`
   (L3829–3858) — 27.8 s standalone, times out under load (whole-file run 868 s under load).

**Verdict: raise both budgets 30000 → 60000.** The ~30 s is legitimate designed work: 13–15 full historical
re-inspections per test, each re-snapshotting the entire 300-file runtime inventory through the Windows safe-access
double-read protocol (~1.5–1.8 s each). No anomalous phase, no environmental failure found. Details and numbers below.

## 1. Test mechanics (what the tests exercise)

Both tests drive the recovery-review CLI through `recoveryFixture()`
(`tests/helpers/runtime-config-rebind-fixture.ts` L1231). Its `call()` writes a request JSON and invokes
`run()` → `fixtureCall(runEntrypoint, …)` (L1184–1185, L587) — **in-process**, `bin/run.ts` `recoveryReview`
(L5851), **not a spawn chain**. Each call enters `openInternalRecoveryReview`
(`bin/runtime-config-rebind.ts` L1477), which performs a full historical inspection, opens the workspace SQLite,
and reserves/transitions the `vida-recovery-reviews` governance operation.

- Test 1 calls: `prepare`, `inspect`, `begin`, `complete` ×3 (idempotent replay, then changed-observation conflict).
- Test 2 calls: `prepare` (with originalContexts), `begin`, `inspect` (rejects), `begin` (reissue-forbidden),
  `inspect` (after concurrent Source edit), `complete` (rejects on retained-request/source drift).

## 2. Where the time goes (measurements)

### 2.1 Phase timings — scratch replicas with hrtime around every phase

Scratch replicas (deleted after measurement) reproduced both tests exactly and timed each phase. Three runs of the
test-1 replica: totals **29.9 s / 29.1 s / 31.8 s** (the real test measured **35.3 s** standalone, timing out at 30 s).

| Phase (test 1)              | Time        | Full historical inspections inside |
| --------------------------- | ----------- | ---------------------------------- |
| `recoveryFixture()`         | ~1.0–1.1 s  | — (fixture construction: copies the 300-file inventory into a tmp root + seeds state) |
| `call('prepare')`           | 3.7–4.2 s   | 2 |
| `call('inspect')`           | 1.8–1.9 s   | 1 |
| `call('begin')`             | 5.8–5.9 s   | 3 |
| `call('complete')` ×3       | 5.3–5.7 s ea. | 3 each |
| `databaseState()` before/after | 2–4 ms ea. | — |
| **Total**                   | **~29–35 s** | **15 inspections ≈ 27 s (≈91%)** |

Test-2 replica (exact 6-call structure incl. the reissue-forbidden `begin`): **21.2 s** quiet-host
(reported standalone 27.8 s; gap consistent with expect-rejection overhead and run conditions).
13 inspections ≈ 21 s; fixture with `configuredContext` ~1.0 s.

### 2.2 Inner instrumentation — every call spends its time in one function

Temporary hrtime marks inside `bin/runtime-config-rebind.ts` (reverted) show, per historical inspection:

| Block (per inspection)                              | Time          |
| --------------------------------------------------- | ------------- |
| `loadRuntimeConfig` + baseline/receipt/identity      | ~60–115 ms    |
| **`runtimeBinding` → `captureSourceRuntimeBinding`** | **1443–1650 ms** |
| schema SHA, projectSet, workspaceDb, maintenance, engineDb, wave reconcile | ~100–190 ms total |

`runtimeBinding` (L2940) takes the source-mode branch → `captureSourceRuntimeBinding` (L2904):
`runtimeExecutableInventory` walks **300 files / 7.2 MB** (`tooling/maintained-source-inventory.ts` L118; measured
47–81 ms), then `snapshotDeclaredSources` (`src/orchestration/scoped-source-snapshot.ts` L521) reads and SHA-256s
all 300 files.

### 2.3 Why the snapshot costs ~1.5 s per inspection (microbenchmarks, real tree, warm cache)

| Operation                                             | Time   |
| ----------------------------------------------------- | ------ |
| raw `readFileSync` ×300, single pass                  | 23.8 ms |
| raw double pass + exists checks                       | 58.2 ms |
| **safe access: exists+read ×2 per file (the Windows snapshot path)** | **798 ms (13.7× raw)** |
| safe access: readBytes only ×300                      | 352 ms |
| single safe read vs single raw read                   | 1.34 ms vs 0.06 ms (22×) |

The Windows provider (`windowsAccess`, `src/config/safe-repository-access.ts` L5236) defines **no `readStableBytes`**
(only the Linux provider does, L5534). So `readScopedSourceBytes` (`scoped-source-snapshot.ts` L482) falls back to the
double-read stability protocol (L505–512): `fileExists` + `readBytes` + `fileExists` + `readBytes` + full-buffer compare,
per file. Each safe read pays `assertAncestorChain` (L1703; **`maxDepth = Infinity` on win32** — lstat every ancestor
up to the drive root), `windowsOpenRoot` (full fs-safe root validation + open), pinned open/read/fstat-before/
fstat-after/close, and two `liveQualifiedWindowsBinding` checks; each `fileExists` pays
`assertNoSymlinkParentsSync` (lstat per parent) + lstat. ≈36 syscalls/file × 300 files ≈ **~10.8k syscalls per
capture** ≈ the measured 1.3–1.6 s on this host.

### 2.4 Why 15 inspections per test (protocol, not waste)

- `openInternalRecoveryReview` always inspects first (L1494).
- `openRecoveryReview` (reserve/resume) runs `#assertRecoveryReviewContext` → `verifyContext()` inside its
  transaction (`src/host-state.ts` L8371, L8380).
- `begin`/`complete` transitions run `#transitionRecoveryReview` → `#assertRecoveryReviewContext` → `verifyContext()`
  again (L8474).
- `verifyContext` is the closure calling `historical()` again (`bin/runtime-config-rebind.ts` L1590–1597); it must
  re-run `captureSourceRuntimeBinding` because `contextBinding` compares `runtime: value.runtime_binding` — the
  bundle digest of the 300-file inventory — against the retained request (TOCTOU defense against concurrent Source
  edits; test 2 depends on exactly this rejection).
- `inspect` with a retained request takes the early `historicalInspection` branch (L1553) — 1 inspection, no store
  transition.
- Additionally `#assertRecoveryReviewContext` re-snapshots `binding.source` (the small source-scope paths,
  `host-state.ts` L8353–8365) — cheap (4–7 files), not a cost driver.

Counts check out: prepare 2, inspect 1, begin 3, complete 3 → test 1: 2+1+3+3+3+3 = **15**; test 2: 2+3+1+3+1+1 = **13**.

## 3. Environmental suspects — all cleared

- **LibSQL EBUSY retries**: none. SQLite phases measured 10–62 ms each (`workspaceDb` 40–62 ms, `db-open` 9–10 ms,
  `maintenanceSnapshot` 18–25 ms); no retry loops observed in any trace.
- **`@openclaw/fs-safe` missing**: resolves on this host; the live qualified Windows native binding is used by every
  read (benchmarks completed; no fallback failures).
- **Windows symlink EPERM**: none observed.
- **Spawn chains**: none — all calls are in-process (`fixtureCall` → `bin/run.ts` entrypoint).
- **Fixture construction**: ~1 s (300-file inventory copy + seed) — real but not dominant (≈3%).
- **AV-style growth**: repeated same-process captures in the microbench grew 802→1488 ms over 4 iterations; in-test
  captures were flat at ~1.5–1.65 s across all 15/13 inspections, so this did not affect the tests.

## 4. Budget location

- Both budgets are the tests' **own third argument** to `test()`/`test.each()` (bun:test per-test timeout):
  test 1 at `tests/runtime-config-rebind.test.ts` **L663** (`30000,`), test 2 at **L3858** (`}, 30000);`).
- The suite runner `test:repair:pinned` (`packages/agent/package.json` L529) passes `bun test --timeout 5000`;
  that default applies only to tests without their own timeout — it does not govern these two.
- `bunfig.toml` `[test]` sets no timeout.
- Precedent in the same file: the sibling recovery test `'internal recovery UNKNOWN survives reopen…'` (L666) already
  uses **60000**.

## 5. Recommendation

**Raise both budgets from 30000 to 60000 (two single-token edits at L663 and L3858).**

- Measured legitimate work: test 1 ≈ 29–35 s (15 inspections × ~1.8 s + ~1 s fixture); test 2 ≈ 21–28 s
  (13 inspections + heavier configuredContext fixture). 60 s gives ~1.7–2× headroom over quiet-host measurements and
  covers the observed under-load timeout for test 2.
- The work is designed behavior, not a regression: every phase transition re-verifies the full recovery context,
  including a fresh 300-file inventory snapshot, through the attested safe-read double-read protocol required on
  Windows. The 30 s budget was simply set below this host's real cost.
- Targeted "fix the slowdown" candidates were examined and rejected for this lane's smallest-safe-fix scope:
  1. **Cache the inventory capture across `historical()` calls within one invocation** — breaks `verifyContext`'s
     `runtime_binding` re-comparison (concurrent-Source-edit detection is the design; test 2 asserts it).
  2. **Reduce inspection count per operation** — changes recovery-protocol guarantees these tests pin down.
  3. **Speed up Windows safe reads** (cache root fd / ancestor chain per snapshot batch) — touches core
     `safe-repository-access.ts` attestation semantics (per-read root re-validation is intentional); needs design
     review, not a minimal lane fix.
  4. **Shrink the fixture inventory** — changes the source-mode shape the tests verify.
- If load margins tighten later, the structural follow-up is a design-review lane to amortize the inventory capture
  per CLI invocation (potential saving ≈ 24 s/test, ~15 × 1.6 s → ~2 × 1.6 s); it changes verification timing
  semantics and must not be bundled into a budget raise.

## 6. Evidence artifacts

- Reproduction: `bun test --timeout 120000 tests/runtime-config-rebind.test.ts -t "internal recovery FAIL settles…"`
  → `(fail) … [35275.17ms] … timed out after 30000ms` (15 expect() calls reached; work completed past the deadline).
- Scratch phase/inner instrumentation and microbenchmarks: numbers in §2; all scratch files deleted and
  `bin/runtime-config-rebind.ts` restored (`git status` clean after cleanup).
- Whole-file context: 868 s under load per lane brief; targeted-only runs per lane constraints (whole file not run).