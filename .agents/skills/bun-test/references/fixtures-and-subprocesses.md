# Fixtures, subprocesses and scoped checks

Use the package's [process, timeout and fixture safety rules](../../../../packages/agent/TESTING.md#process-timeout-and-fixture-safety).

## Scoped checks and test repair

For scoped strict checks, use tooling/quality-current.ts's createCompilerProject.
It resolves explicit package-relative entries against packageRoot and preserves
absolute entries, so a generated config in another directory keeps the same
compiler roots. Keep inherited strict options and ambient declarations intact.

Use explicit test paths and an anchored `--test-name-pattern` for a focused
development check. Inspect the exit code and assertions. For scoped lint, retain
`--type-aware --max-warnings 0 --config oxlint.config.json` from the maintained
`tooling/knip-precommit.ts` owner, with selected paths from the executing package
root. Bare `--type-aware` does not load that custom config filename and cannot
substitute for the repository rule check. A name filter is not
complete-selection evidence. For a shell batch of checks, use fail-fast execution
or inspect every individual exit status and log. A later lint PASS must not mask
an earlier typecheck failure through the shell's last-command status. Keep failed
logs and rerun only corrected checks before publication. Bun applies the default timeout per individual
test, not to the whole file, phase or pool. Keep case exceptions and aggregate
child, cleanup and report budgets separate. Do not raise a timeout to make a
result pass.

Preserve a worker's declared base commit when integrating test repairs. Review
only its assigned diff, retain intervening canonical cases/helpers, and reject
unrelated deletions from an older full-file copy. A passing filtered run must
also identify actual executed cases; keep zero-match/skip-only selections
unsuccessful and separate from complete contour qualification.

## SQLite race seams and fixture lifetime

For a deterministic SQLite race, interpose at a committed transaction boundary
on one fixture connection and run the peer's public operations on another.
Bun's returned transaction mode properties can be readonly: wrap its callable
and modes instead of assigning to `.deferred`. Restore the exact original
property descriptor and close the connection through owned cleanup. A seam error
is not the product regression; retain it separately from the actual RED/GREEN.

Split independently testable proof groups before increasing a case's scope beyond
its bound. Reuse one fixture builder with independent roots per named case; do not
carry live state between ordered tests. Keep the original timeout evidence and
all prerequisite transitions, refusal checks and cleanup ownership.
Move each independent assertion group intact, including its native restoration
and receipt oracles. Splitting can add setup work; report per-case reliability
separately from total elapsed time rather than claiming a speedup.

A justified composite-case exception needs the dependent contract and measured
phase costs, not only an overrun. Preserve its freshness/CAS checks and document
the exception in TESTING. Reuse one snapshot for adjacent work/ledger assertions
only when no effect separates them; never cache live authority across public calls.

For repeated fixture setup, measure configuration and database phases separately.
An exact-byte, one-entry cache may retain an inert repository ID; keep each
physical root, derived workspace ID, admission handle and database separate.
Do not reuse a root-bound loaded configuration. Check identical-YAML fixtures
have different workspace identities and isolated database state. This shortcut
does not qualify per-root configuration-loader behavior.
For computed repository adapters, capture the known entrypoint through the
existing bounded runtime closure. Capturing only its own bytes misses package
imports. Check transitive-leaf bytes, digests and fingerprint drift; preserve
the preload's fail-closed admission guards.
Inspect existing mutation-map events before calling a quiet run stalled. Engine
events remain unconfirmed until final report/assertion/process admission. Use
Stryker's existing append-only progress reporter; avoid a second journal or
heartbeat owner. Missing final output or a deadline still means incomplete proof.

Keep pure helper cases independent of filesystem/config initialization they do
not use. Preserve required setup inside the invoking registered body. For a
JavaScript type-guard mutation, exercise values that actually reach that guard;
an earlier public nullish fallback can legitimately normalize null/undefined.

Scope hooks to cases that own the fixture. Await all work and restore mocks and
resources in `finally`. Keep cleanup in `finally` while preserving the original
and cleanup errors. Register each test file's own cleanup hook. If a case times
out or a child remains unobserved, retain its fixture root and report UNKNOWN;
do not retry or delete it without the owning recovery rule.

For initialization expiry, prove a real pending retry and unchanged persisted
state before advancing only the serial case's wall clock across its original
deadline. Keep the jump below quarantine and timers real. Attach rejection
observation before suspension, drain the binding, and restore the clock in
`finally`, preserving body and drain failures separately. Follow
[TESTING's expiry contract](../../../../packages/agent/TESTING.md#process-timeout-and-fixture-safety).
For parent-body mutation activation, invoke the canonical binder in that body
under the real receipt lock; never copy subprocess counters into parent proof.
When a child-only failure first ends a registered scenario, exercise its real
parent counterpart in that same body before launching the child. A failed
replacement probe must leave the receipt pending and byte-identical, restore
its module mock, and assert the actual cause identity before the original child
starts. Keep successful recovery after the owning scenario's failure assertions;
do not reorder tests or bind the receipt early to manufacture activation.
When a retry owner uses `Bun.sleep`, observe that owner for a zero-retry assertion;
a `setTimeout` spy no longer proves the absence of delays. Restore the sleep
method in `finally` and retain the actual typed denial and unchanged-state checks.
Keep a mutation target out of fixture construction when its failure would abort
`beforeEach`. Build controlled expected data from the independent contract and
real fixture inputs, then invoke and assert the target inside registered bodies.
A hook error is UNKNOWN, even when its printed case name looks like a body.
For a contract that forbids retry, an owned sleep observer may reject an
unexpected invocation immediately and assert zero calls after restoring the
method. Preserve ordinary operation errors, including rejected undefined.
Keep typed error/state assertions and require fresh native proof; a5s timeout
against a5s production retry deadline cannot establish assertion-confirmed Killed.
The same observer can cover expiry only after the real pending probe and the
verified jump past the absolute deadline. At that point retry is forbidden;
observe both the binding await and its pending drain without releasing the
guard/quarantine. This does not prove mutations using another async mechanism.
The current function audit indexes literal test names and direct body assertions.
For a small scenario table, keep named wrappers with meaningful result assertions
and share the expensive scenario body. Mark fixture success after each wrapper's
assertions. Bun-valid interpolated registration alone does not establish audit
recognition; helper execution and static links remain different evidence.

For asynchronous case custody, enroll each root before the body can suspend.
Teardown must observe a pending body directly; a `finally` that marks failure
only after settlement is too late. Check the monotonic deadline again after
owned connection cleanup and before deletion. Use the runtime-config fixture's
case owner for its composite repair cases. Keep the same bound in that owner
and the Bun case. Qualify pending teardown with a real expected-timeout child,
preserving its failing child result and retained root separately from the
passing parent control.

## Child environments and terminal evidence

For child runners, test explicit environment deletion as well as inheritance,
and verify observation timers are disposed when output completes early.


For child programs, use Bun's `process.execPath`. For `-e`, pass named
environment values or serialize inert literals with `JSON.stringify`; do not
assume Node's positional argv layout. Observe stdout/stderr and native terminal
status. A signal request, missing PID or missing marker does not prove that a
child or descendant stopped. Arm a real timer before a readiness handshake when
the test depends on observing a deadline. Keep child, cleanup and parent limits
inside the owning case bound.

Use `tests/helpers/synchronous-child-outcome.ts`'s
`requireSynchronousChildSuccess` for isolated test-process health and completion
markers. Ordinary errors preserve the distinction between child infrastructure
failure and body assertion failure. A successful parent guard does not provide
the child's assertion causality or coverage counters.

Prepare public CLI child environments through the existing pinnedEnvironment
owner before launch, preserving explicit caller overrides. A raw environment
can make the entrypoint reload operation modules after cache-routing self-
reexecution. This preparation changes no authority or UNKNOWN predicate.

For callable CLI main tests, use its injected local exit recipient. Preserve
the exit-code assertion without mutating the Bun test process. Check native
command exit independently from the printed case counters.
Captured query-path admission proves which bytes load, not whether Bun creates a
fresh module instance. A query on an already imported module can reuse its cached
state. For a CLI invocation context, resolve it through the production validators
once per main call instead of relying on query imports or cache mutation. Private
package-data fixtures keep scoped environment restoration, local exit recipients
and the original initialization-error boundary; they are not native artifact proof.

An expected-UNKNOWN child control keeps its fixture retained after assertions
pass. Use the same cleanup owner as the real caller, with retention scoped to
the selected root and without resetting caller custody callbacks.
For request comparisons, derive expected values from independently seeded or
persisted fixture facts. Avoid invoking the production request builder again
as its own oracle. Keep versions and maintenance state explicit and never
reuse a test snapshot as production authority.

In copied snapshot fixtures and hidden diagnostic directories, pass explicit
`./` test paths so Bun treats them as paths instead of rediscovering files. Assert exact child file and case counts when fixture
cardinality matters. Keep fixture preparation separate from the case deadline.
Do not delete fixture state until assertions and owned checks succeed.
