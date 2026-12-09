# Performance and parallel diagnostics

Use the package's timeouts and evidence gates for every diagnostic.

## Profiler readiness and stage probes

Qualify an optional profiler on an inert pass and an intentional assertion
failure before using it on an owned product case. A runtime export, accepted
flag or successful test does not prove a usable profile was emitted. Record
missing output or native crash separately; retain the original process result.
For repeated stage probes, aggregate fixed-label counters instead of emitting
one row per nested read. Keep nested intervals separate and bounded; diagnostic
limits must not be mistaken for product failures or numeric qualification.

## Timing, process effects and resource contention

Read executing-package bytes through `readRuntimePackageResourceBytes`; a
controlled beforeimage overlay delegates to `readRuntimePackageSourceResourceBytes`.
Direct SafeAccess `readBytes` can create CAS sidecars and fail on the immutable
execution image. Before the full contour run, check a new package-reading fixture
with the package mounted read-only and its caller context and scratch writable.
An immutable package and a mutable configured caller have different ownership;
making the caller config read-only can fail a global hook before the selected case.

When a Bun PASS row exceeds its declared case bound, follow TESTING's monotonic
setup/cleanup deadline rule. Check whether preparation throws before the body's
finally exists. Establish owned close handling before opening resources, preserve
setup and cleanup causes, and do not launch another phase after expiry.
When a shared controller constructor throws, fence later hooks and bodies with
the original failure instead of recreating it per describe block. An explicit
failure envelope preserves thrown undefined. Retain both raw child streams at
the uncertain-command boundary and bounded phase records inside owned scratch;
buffered stderr cannot explain a child killed before it returns. Use the existing
owned-cleanup helper to retain primary and diagnostic/close failures together.

Separate case timeout from protocol age thresholds. Compare identical complete
scopes under the same resource conditions. Record whole-command timing and
startup, collection, setup and child outcomes separately. Partial reporter rows
are not complete per-file timing weights. Do not infer speedup from operation
counts or instrumented wall time.
Verify the profiler artifact exists before attributing cost. The qualified Bun
test probe accepted --cpu-prof but emitted no profile. A bounded bun:jsc profile
started from a non-awaiting beforeAll and settled by afterAll captured the native
test stack; retain its raw stack data and distinguish sampled CPU from elapsed
time. A hot validation/canonicalization owner can justify a small equivalent
derivation change; verify exact bytes, dangerous data keys, descriptors and
rejection behavior before its native caller. Do not remove fresh runtime or
authority reads because their stacks repeat. Alternating micro comparisons with
overlapping ranges or warmup drift do not establish end-to-end speedup; overlapping
static checks likewise disqualify focused test times as performance comparisons.
When a profile identifies a scalar guard that allocates a single-condition
array per node, prefer its exact boolean expression. Preserve eager evaluation
for multi-condition guards and retain complete descriptor/Proxy/limit controls.
Check the owning contract suite before its native caller, then qualify the
changed input through the existing complete contour stage. A cheaper expression
or a faster focused observation alone does not close an earlier timeout.
Upgrade/activation/output presence probes use the existing observer without memoizing live
state; native controls must retain active-CAS denial and the unsupported-provider
fallback. Never replace writer CAS or durability with this read-path optimization.

For a repeated SQLite BUSY wait in a functional lease-denial case, use
[TESTING's native-denial control](../../../../packages/agent/TESTING.md#process-timeout-and-fixture-safety).
Keep the real lock, exact connection, healthy retry and production timing policy;
do not replace the native denial with a thrown error.

For refusal before a write transaction opens, a private connection's query_only
mode can supply a native SQLITE_READONLY control. Qualify BEGIN IMMEDIATE on the
selected Bun/SQLite first. Preserve zero body/rollback calls, unchanged native
rows and artifacts, and no open transaction. Restore the observed original mode
through owned cleanup before the healthy control. This proves a pre-BEGIN denial,
not a BUSY lock, contention timing or persistence recovery.

For mutation resource pressure, distinguish disposable Bun `.pile` transpiler
cache from fixture/evidence data. Follow TESTING's isolated worker cache policy;
retain the exact cleanup manifest and every database, raw receipt and UNKNOWN
fixture. Cache deletion or disabling alone establishes no test/mutation result.

Check the actual mount backing a private fixture, including bind mounts. Use
TESTING's retained-host-tmpfs rule for disposable functional/process-recovery
cases; preserve all fsync calls and failed roots. This is not power-loss
durability evidence or parallel-coverage qualification.
Use the existing isolation owner's explicit `VIDA_QUALITY_RETAINED_SCRATCH_ROOT`
option for a qualified retained host root; it must already exist, be absolute
and resolve outside `packages/agent`. Keep its capacity/type receipt and unique
per-stage scratch. Never substitute a namespace-only ephemeral tmpfs or reuse a
failed root. Default storage and all timeout/evidence gates remain unchanged.

Classify real reader effects. An immutable `readFileSync` dependency and a
SafeAccess reader that creates compare-and-swap sidecars have different resource
behavior even when they share a path. A common parent directory alone does not
prove a conflict. Review transitive reads, writes, mocks, clocks, environment
and module order before changing resource tags. UUID leaves do not establish
whole-run independence.
For no-sidecar-creation controls, count `O_CREAT`, not every open of a CAS name;
verified observations probe retained lock names read-only. Qualify the observer
with an actual guarded-read positive control and keep native contention proofs.

Parallel coverage remains subject to the serial fallback and activation gates
in TESTING.md. A scheduler or native fixture pilot proves mechanics only. Do not
use partial receipts, child-local worker IDs, direct-child exit or released
measurement reservation as proof of descendant/effect quiescence or numeric
qualification. Preserve one final evidence owner and one checked global merge.

## Bun reference documentation

Use current official documentation for the affected Bun behavior:

- [Runtime behavior and per-test timeouts](https://bun.com/docs/test/runtime-behavior.md)
- [Lifecycle hooks](https://bun.com/docs/test/lifecycle.md)
- [Mock restoration](https://bun.com/docs/test/mocks.md)
- [Coverage limitations](https://bun.com/docs/test/code-coverage.md)
- [Runtime plugin loading](https://bun.com/docs/runtime/plugins.md)
- [SQLite close behavior](https://bun.com/docs/runtime/sqlite#close-throwonerror-boolean-false)
