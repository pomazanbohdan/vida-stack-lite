# Regression design

Use these techniques to connect the regression to its owning contract and select an assertion that can fail for the right reason.

## Contract and assertion design

Start from the contract and the function or boundary that owns it. Map each
plausible regression to a fixture, a concrete case, and an assertion at that
boundary. Use Zero, One, Many, Boundary, Interface, Exception and Simple. Add
Replay, Persistence and Cross-surface consistency where the contract needs
them. For stateful behavior, consider Fresh, Explicit, Persisted and Replay
modes. Explain why an inapplicable scenario does not apply. A category label,
placeholder or broad suite pass is not scenario evidence.

Prefer a focused unit check plus integration checks at supported CLI, SDK,
database and subprocess boundaries. Isolate fixtures and control external
dependencies. Keep persistence, restart, compare-and-swap, failure-before-effect
and UNKNOWN behavior real. Use deterministic property checks and independent
models where they protect the contract. A new test layer should cover a distinct
regression risk. For callbacks passed to native APIs, follow TESTING's
[actual-callback law checks](../../../../packages/agent/TESTING.md#rolling-contour-repair-cycle):
observe the real callback/arguments, delegate and restore the native operation,
then assert its documented laws alongside public behavior. Keep that evidence
distinct from coverage and mutation confirmation.

## SQLite inputs, images and native calls

SQLite catalog tests include legal user names that resemble the internal prefix,
such as sqliteXledger and SQLiteXarchive. SQL LIKE treats underscore as a
wildcard; a literal sqlite_ prefix filter uses GLOB 'sqlite_*'. Verify actual
catalog rows, rejected extra schema and preserved input bytes. A cloned Host
keeping rows alone does not prove that its inventory included those objects.
Use native bigint expectations when safeIntegers is enabled.

Before observing SQLite calls, inspect actual method ownership on the selected
runtime: a Statement method can be an own function rather than a prototype method.
Qualify cached/repeated calls, exact return/error forwarding, native CAS results
and full descriptor restoration. A numeric handle is not a connection identity;
join the actual object to its existing verified file owner. Inert mechanics never
qualify an issue child or replace its consumed-row proof.
An existing-only opener's identity registry does not cover a create-capable Host
opener. Missing identity keeps that connection unqualified. Observe the actual
owner without extra SQL, product hooks or a filename/stat fallback. Retain native
terminal and raw output before failing an incomplete observer, so fixture cleanup
cannot erase that diagnostic failure.
Save original functions before mocking a live module namespace. Correlate the
exact opener return with its consumed native PRAGMA and stat results. Distinguish
direct bigint snapshots from same-path guard calls by their original options;
missing or ambiguous observations remain incomplete. A passing diagnostic still
needs the maintained collector's combined budgets, joins and refusal controls.

For an inclusive SQLite image-byte boundary, build a real database at the exact
native page size/count. Delete an allocated padding BLOB to retain the image's
high-water size and free pages for a real merge. Assert actual page/freelist
metadata, exact serialized length, public success, reopened rows/integrity and
the output bound. Invalid trailing padding or a deserialization mock cannot
prove acceptance at the supported input limit.

For image schema-order assertions, preserve actual SQLite encoding. A UTF-8
Buffer comparator is not a general model for UTF-16 BINARY collation. Real
UTF-16LE/BE images and opposite-order Unicode names expose this difference;
assert encoding, rows and integrity after reopening. Keep native metadata fault
denial and healthy retry separate from these supported-input controls. Forward
unrelated mock method/property operations with their native receiver and typed
unknown values; retain the generic native signature at the fault boundary.

## Sandbox, scheduling and report fixtures

For nested bwrap input failures, inspect mount visibility before changing module
resolution or copying packages into the sandbox. Bind the qualified parent
repository read-only after fresh device and temporary mounts, then rebind only
the owned operation directory writable, the sandbox read-only and scratch writable.
Captured parent context/tool inputs need visibility as well as dependencies.
For fixture data loaded through filesystem APIs rather than imports, follow
the visited helper's input owner in the existing capture. Reuse its bounded
read, freshness binding and final projection; do not add a global data list or
copy uncaptured live bytes into a mutation sandbox. If JUnit lists only a subset
of selected files, inspect the retained baseline outcome and first failing
fixture before rerunning. A bailed setup failure is incomplete evidence, not an
assertion-confirmed kill.
Reuse the existing initialization-bundle helper for matching copied-resource
fixtures; qualify exact bytes, modes and path sets before replacing a manual
list. Bind reached contained-controller docs through the same capture, checking
its running aggregate before retaining another bounded read. Do not add a
separate scan or global documentation list. Writer setup may reuse the existing
in-process preparation helper while retaining actual public operations under
test; readonly setup must stay at its earlier synthesis-only boundary.
When synthesis and the TRACE CAS already belong to a fixture, reuse the maintained
`runPrewriterFixtureInProcess` leg instead of repeating synthesis or CLI bootstrap.
Keep the actual writer issue/report and the fixture's TRACE/PLAN observations.
Readonly preparation may use `runSynthesisFixtureInProcess` with the same existing
ledger/bridge/source. Require exactly one synthesis action, its configured workflow
and exact persisted observation; stop before prewriter issuance. Leave actual
public capture/release/controller operations as the test subject. A terminal
repair fixture may explicitly omit final-assurance inputs it never consumes;
its return type must omit the path, while ordinary callers still form real inputs.
For constructor failure, register handles as acquired and verify reverse cleanup,
all causes and thrown undefined with real native handles. Distinguish that unit
proof from bridge faults and persisted recovery. Separate independent state
matrices when each needs its own original case budget; preserve every mutation
and real restoration, and measure total cost separately.
Qualify temporary and shared-memory parent roots with actual reads/imports,
nested spawn, denied writes, unchanged bytes and owned output/scratch writes.
A later parent mount can hide an earlier child mount. Preserve failed runs and
use fresh measured inputs after a correction; never bypass descriptor validation.

For inert mutation-worker isolation, qualify namespace PID1 and host orphan
reaping together: host Tini `-s`, bwrap `--unshare-pid --as-pid-1`, then inner
Tini owning Bun. Validate writable mount destinations as well as sources;
a symlink at `sandbox/.tmp` can redirect a scratch mount. Retain timeout, signal
and no-PID results distinctly even when a negative-control test passes. Observe
native init/start identity and actual child proc state before exit; missing
readiness markers alone do not prove descendant cleanup. These mechanics are
not real-suite resource independence or pool admission.

Qualify bounded scheduling with controlled promises rather than sleeps: hold the
first invocation while later slots finish, then assert refill bounds, input-order
results and publication. Stop new assignments synchronously on UNKNOWN or a
failure, but drain every already-started invocation. A missing row from a thrown
invocation must not discard a later sibling's real result. Keep all indexed
failure/resource causes, including thrown undefined, and distinguish a below-
minimum allowance from a broken allowance provider. Keep synchronous publication
and terminal-custody invocation contracts explicit before wiring a real pool.

For a report overlay, qualify actual host bind-source resolution with two held
workers before adding staging copies. Preserve the runner's logical report,
sandbox and configured-context paths, and require real mirrored mount targets.
Publish exact raw output only after native group/capture closure; preserve exit0
for surviving mutants. Include generated assertion-context and hashed adapter
modules as well as JUnit, streams, body events, receipt and configured context.
Pre-read the bounded closure and reject collisions before canonical writes;
exclusive durable publication failures retain both private and partial roots.
The unchanged confirmer and persisted proof reader still own admission.

## Async results, cleanup and fault injection

For asynchronous failures, await the owned promise before asserting. Keep the
original work error and cleanup error, including `throw undefined`. Restore
spies and injected faults before retrying through the registered cleanup owner.
A test that reaches an early denial has not exercised a later target boundary.
Use a phase marker or direct observation to prove the intended operation began.
Limit injected faults to that phase. If a mutation skips the intended call,
forward later owners unchanged so their cleanup does not mask the failed assertion.
After capturing a failed behavioral assertion, run necessary cleanup and preserve
that error. Keep later behavioral probes on the successful path. A later passing
matcher consumes assertion provenance; the adapter must not carry it forward.
`completeOwnedCleanup` joins a primary cause only when cleanup also fails. If a
catch stores the body error, explicitly rethrow it after successful cleanup.
A throw already propagating through finally resumes automatically; retain that
contract rather than changing the helper to throw on successful cleanup.

For expected-success async target calls, reuse `expectAsyncReturned` from
`tests/helpers/expect-rejection.ts`. It observes one invocation through Node's
doesNotReject and retains its exact value, including fulfilled undefined. Keep
separate exact result/event checks and leave setup/cleanup outside it. The real
adapter control qualifies imported helper attribution and rejected undefined
with zero native JUnit assertions; the concurrent Bun-matcher zero-count case
still remains unproven. The timing contour separately qualifies its async calls
through actual injected mutants; a passing original alone is not mutation proof.
Check value shape/type before a property access or regex matcher can throw its
own argument error. Preserve unproven results without padding assertion counts.
Pass the original operation to an expected-denial assertion. A positive-only
`doesNotReject` wrapper replaces the product error with an AssertionError.
After an accepted report completes a wave, bind the response to the bridge's
resulting phase; it can be `resumed` rather than the intermediate `reported`.
For expected rejection identity, await `rejectionReason` from the same helper
and then assert the returned error. Do not await a Bun matcher typed as returning
void; removing that await alone does not establish operation completion before
fixture cleanup. Format only the changed TypeScript files with the existing
package-pinned `bun fmt --no-script` owner before staging. The normal hook still owns the complete
captured static checks; a local preflight never replaces or bypasses it.
For descriptor/image regressions, exercise the actual capture with a Proxy
rather than replacing a module whose import route may change. Assert the returned
image's identity, prototype and nested alias isolation, and verify a later ordinary
call still succeeds. Envelope images are owned and mutable; do not assume the
deep-freeze contract of the separate public-ingress validators.
Keep property suites with their direct source owners. Share inert arbitrary and
seed/run/replay configuration rather than configured-context setup. When splitting
a mixed property, map every prior validator and assertion to its new owner;
broad unknown-value generation does not replace individually corrupted valid
requests. Keep private config/context capabilities in the configured Cedar tests,
and preserve historical retired receipt selection separately from active files.
For dependency-fault controls, retain the real dependency operation and observe
its result before altering a diagnostic view. Label malformed dependency output
explicitly; restore a scoped prototype spy before invoking captured validators.
Check a normal operation afterward. Never turn fixture health, matcher misuse or
missing result-property access into mutation-kill evidence.
For a capture UNKNOWN, distinguish child termination from complete pipe and
durable-file capture. Log existence does not prove EOF, sync or close. Keep the
existing capture deadline; inject faults on exact real file handles and prove
all close attempts plus retained ordered error codes. A gated sync control must
release and await its cleanup before restoring spies or disposing the fixture.
Use the existing `expectReturned` helper for expected-success synchronous setup
inside a test body; do not construct the mutable subject at module scope.
`describe` callbacks also run during registration. Keep their Source-dependent
loads inside the registered bodies that consume them. A failed `beforeAll` is
hook evidence, including a hook AssertionError; it is not an assertion-confirmed
kill. Do not hide that error or cache its failure to manufacture body evidence.
The shared synchronous helper uses `doesNotThrow`; the real-adapter control
copies its maintained bytes and checks thrown undefined while rejecting invalid
arguments and unrelated runtime errors. This control does not qualify actual mutants or justify a generic
JUnit Error exception. Preserve its exact native AssertionError/body attribution.
For a synchronous Cedar function spy, finish imports before installing it and
restore it in finally without an intervening await. Confirm restoration with a
real subsequent call. Module replacement and asynchronous provider cases retain
their separate namespace-restoration rules below.
Keep arbitrary UTF-16 values in path properties. A lexical POSIX normalization
proof missed Bun's native replacement of lone surrogates with U+FFFD. Preserve
that counterexample, explicit high/low-surrogate denials and accepted literal
replacement characters when simplifying path guards. Do not narrow a generator
to make a refactor pass; qualify the executing runtime's string behavior.
For descriptor-backed Proxy fixtures, cover both a valid captured image and an
invalid image whose live getters would pass. Dense arrays need a control that
reorders own keys and a nonnumeric length descriptor with a counted coercion
hook. Require no live gets/coercions, and assert image shape before inspecting
its properties. Keep temporary intrinsic changes synchronous and restore the
exact original descriptor while preserving primary and restoration errors.
Public authorization and governed-write validators return frozen owned images.
Check value equality and alias isolation; callers consume the returned image.
For a scope-denial control, first bind the operation hash to the captured fields
so another guard does not hide the target. Keep invalid matcher arguments
outside assertion-confirmed kills. A generic JUnit Error and a testcase's total
expectation count do not prove that its throwing matcher compared values.
For large-return rejection cases, use native `assert.throws` with a bounded
message expectation. A failed Bun `toThrow` can dump the return into stderr and
JUnit beyond custody limits. Keep type and boolean equality assertions for large
success values so an unexpected value cannot expand the evidence. Verify an
intentional missing-throw control separately; it is not a mutant kill. Native
path assertions preserve custom labels without relying on generic JUnit Error.
Keep every corpus value, including lone surrogates, and all seeds/runs unchanged.
Aggregate-budget fixtures can use many short unique lists to avoid quadratic
per-list schema work. Independently count all fields at the exact boundary and
one above; if the exact-limit input intentionally violates a later rule, assert
that later rule and do not call the whole ledger valid. Earlier schema rejection
does not qualify a later semantic predicate.
Lifecycle discovery treats strict JSON imports as data, even when their strings
mention hook names. Malformed JSON and executable-module parse failures still
fail closed; never skip an executable dependency to obtain a Killed result.
On Bun1.4.3 and package-selected Bun1.4.4, avoid asymmetric matchers inside
`toMatchObject` when the value is read afterward: the matcher can replace actual
fields (verified upstream issue https://github.com/oven-sh/bun/issues/24551).
The retained 2026-10-25 synthesis probe confirms string fields become matcher
objects on 1.4.4; WORK owns its exact evidence. Assert object discriminants, then
`Array.isArray`, scalar types and exact values separately; preserve fixture bytes.

For an existing awaited try-body with synchronous owned cleanup, the package
finisher can join a tagged outcome in finally without moving returns or callback
identities. Use the async owner when cleanup itself requires awaiting. Preserve
both native failure causes and the retained retry owner in the public regression.

For paired lock cleanup, nest the existing close accumulator in ownership order.
Assert every close attempt and preserve all work/cleanup causes, including a
thrown undefined value and a sole cleanup error by identity. A fault injected
after a real native close proves cause aggregation, not SQLite I/O failure.
For cause arrays containing undefined, assert exact length and each indexed cause
by identity; loose array equality missed a removed undefined cleanup slot in a
real mutation control. Observe distinct database handles when targeting setup
phases: repeated client integrity queries are not separate client constructions.
Retain an expected-UNKNOWN fixture independently of successful assertions.
When several cases share a fixture root, track retained reservations by their
operation paths. Cleanup of a later applied operation must not clear retention
for an earlier UNKNOWN operation. Do not assert file-store terminal records for
a composition fixture whose declared reservation owner is an in-memory store.

For filesystem repair faults, prove that interception reaches preloaded named
imports. Use the qualified namespace-snapshot/module-replacement pattern from
TESTING and await both registration and restoration. Keep these cases serial.
Copy original exports with `{ ...fs }` before the first replacement; a live ESM
namespace is not a restorable snapshot.
For host-capability provider scenarios, use the existing parent-process cases
with qualified body-local synchronous subject loads and scoped restoration of
both complete provider namespaces.
This keeps assertions and coverage in the measured process. Module mocks remain
serial until shard qualification; mock.restore() does not undo mock.module().
Assert effects and all retained causes, not only the mock calls. Exercise denied
exclusive creation and a foreign afterimage after successful rename separately;
neither grants ownership of a file created by another actor.
The canonicalizer failure case also uses a parent-process namespace snapshot,
fresh typed query import and awaited restoration, followed by a real restored
target call. Keep its assertion in that process: a nested child's health failure
cannot establish the target's causal mutation evidence. Preserve both body and
restoration errors rather than allowing finally to replace the primary failure.

For a bounded release read fault, keep the file regular with one link until the
read begins. Unlinking after open triggers the earlier identity guard and cannot
qualify a later read-error assertion. Preserve target/temp bytes and restore
aliases before observation; real close followed by an injected error proves
cause aggregation, not failed native I/O.

For interrupted publication recovery, fail the real store method immediately
before its final CAS after actual prerequisite validation and packet/reference
publication. Restore the method through the owned cleanup accumulator, then
retry against that persisted intermediate state. Assert the same packet bytes,
reference, generation and Host versions, plus the newly committed result. Do
not manufacture intermediate rows through SQL or replace authority with mocks.
This controlled method-boundary fault does not prove a process crash or power
loss. Keep fresh public CLI success separate from this recovery control.
