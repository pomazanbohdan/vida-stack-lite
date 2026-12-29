# Process and fixture isolation

[Testing policy](../../TESTING.md) · Required only for the affected scope.

Run `tests/windows-readonly-metadata.test.ts` in a fresh serial Bun process. Its
scoped filesystem fault injection verifies qualified read-only metadata and
full-attestation mutation routes separately. The controls retain their ordinary
5s case deadlines, restore fault state and preserve fixtures for the parent
process's terminal observation. The native Windows relocation scenario in
`tests/consumer-project-relocation.test.ts` checks synchronous candidate inventory,
exact source bytes and empty-destination admission. Initial inventory and frozen
plan checks use the qualified read-only file identity when available. A refusal
stops observation. Both paths reread verified bytes, and moves still require
full attestation.

Before profiling native tests, qualify the exact command on a private two-case
fixture. Require the intended case filter, no package-script dispatch and a
nonempty profile artifact. Global profiler flags before `test` can select the
package script; native test execution can also ignore runtime profiling flags.
Runtime help and a passing test alone do not establish profiler support.

The default timeout is 5 seconds per individual test, selected explicitly with
`bun test --timeout 5000`. It is not a deadline for a file, phase, child pool or
the whole suite. Explicit per-test exceptions require a contract-backed reason,
such as observing a complete isolated pool or a real recovery quarantine.
Keep aggregate process budgets separate and preserve their cleanup/report
allowance. The product operation target remains 2 seconds; neither test defaults
nor exceptions change it. Do not shorten protocol quarantine to fit a test.

Both `public repair CLI blocks restore without effects` cases in
`tests/repair-cli-behavior.test.ts` have a 20 s budget. They check the
in-process refusal, run the public CLI with its 15 s cap, then verify the
selector, cutoff witness and absence of repair and database writes. The
parent budget includes setup and the existing 250 ms cleanup reserve.

`tests/consumer-clean-initialization-capture.test.ts` uses the default deadline
on both platforms. Its fault injection verifies that an unavailable identity,
a read-only refusal or a changed file or root stops capture without writes.

The case `sealed native pair receives a verified Linux SDK before retarget and replays`
in `tests/release-retarget-state.test.ts` has a
30,000 ms isolated integration ceiling. It covers a provider-response drift
refusal, complete dual-target archive staging and retarget, and terminal
readback through both release CLI commands. It includes real local archive
operations with in-memory provider responses. The default applies to the
separate intake refusals and retained-selection tests.

The exact case `v2 preparation adopts exact preserved bytes into the fresh
initialization receipt` in `tests/prepared-initialization-admission.test.ts`
has a prospective 30,000ms component-fixture ceiling. Its monotonic clock starts
before allocation and includes canonicalization, setup, the complete body,
exclusive-gate close and retained-root reporting. Record the allocated absolute
root before canonicalization, retain it on every outcome, stop later setup after
expiry and preserve both body and budget errors. The prior Windows observation
completed eight functional assertions but failed the default 5s deadline at
24.655s; the sibling v1 case's explicit 30s literal is code precedent, not prior
policy approval. Both remain historical evidence, not a qualified PASS.
One focused parent uses 60,000ms including import, close and reporting reserve;
keep the runner default at 5,000ms and select this exact case. Its constructed
preservation witness is component evidence, not complete Host/archive/release
proof or a fifth coupled C3 case. All other ordinary bounds, R8/C3 exceptions,
the product 2s target and numeric/global walls remain unchanged.

The four Windows clean-initialization integration cases below use a finite
Bun case timeout and the same monotonic budget across fixture setup,
the full body, owned rollback/close and retained-root recording. The previous
coupled fixture runs failed their 5s deadlines at 9.980s, 11.255s and 24.252s;
the exception covers that measured setup plus the unchanged real assertions.
Stop later setup after expiry and retain each root on pass, failure or expiry.
The Host-reader case uses a 10,000ms whole-case Linux bound: observed runs
took5,062ms and5,846ms with the same real locked reader, including rollback
and close. All other non-Windows cases keep the 5,000ms default. One
serialized four-case functional parent has a 240,000ms envelope including
capture, close and reporting reserve. These behavior ceilings establish no
product latency or numeric qualification.

| Exact case name                                                                         | Windows case timeout |
| --------------------------------------------------------------------------------------- | -------------------: |
| initial intent refuses inventory drift and missing config before callback or fence creation  |             45,000ms |
| initial intent refuses preserved byte drift before callback or fence creation           |             45,000ms |
| initial intent refuses same-byte preserved identity drift on held-fence reattach        |             45,000ms |
| a real Host reader blocks callback admission and leaves the exact fence and intent held |             75,000ms |

The inventory-drift case changes valid YAML bytes and requires the exact
inventory refusal before separately checking missing-config refusal and no effects.

The Host-reader row uses 75,000ms on Windows and 10,000ms on Linux for its
Bun timeout and monotonic whole-case budget. A Windows run took50,744ms with
all17 assertions and cleanup under the former45,000ms bound; prior runs took
47,960ms and50,363ms. Its rollback and close remain mandatory. The numeric
300000ms wall and all other selected-case ceilings remain unchanged.

`clean-init refuses pending publication while a profile operation holds Host maintenance`
uses the Windows 45s fixture bound and the Linux 5s default. Both publication
paths must report the held Host fence and leave the pending intent absent.
The two `profile configure` recovery/adoption cases and the two
`public completed Source owner` cases use a 45-second whole-case bound for
isolated Host setup, multiple entrypoint calls and exact replay. In the
initial Linux diagnostic the configure cases completed their assertions in
10.6s and 18.6s and exceeded the per-case test deadline. All existing
deadlines and the five-second default remain in force.

The named C3 case `clean-init reviewed publication binds approval and reports
pristine intent as planned` has an explicit120000ms integration ceiling across
fresh Host fixture setup, native plan/publication/refusal observations and owned
close/retained-root recording. It also changes the approved pending bytes during
inventory validation and checks that the rejected resume leaves the Host fence
absent. It occupies one of the four C3 coupled cases and
uses the existing120s complete-configuration precedent below; it does not qualify
product latency. A single-case parent has150000ms including close/report reserve;
at most two C3 coupled cases use270000ms. The Windows injected-fault case
below runs in its own parent. Other defaults, the four existing R8
exceptions, product2s target and numeric/global walls remain unchanged.

The named C3 case `clean-init applies and retires only verified completed state
while preserving protected files` has the same120000ms whole-case ceiling. Its
fresh fixture drives the public apply and retire routes through real file-only
archive moves, prepared initializer completion, exact released Host-fence proof,
and metadata-only history retirement. The clock covers setup, effects, assertions,
and retained-root reporting. This is the second of at most four coupled C3 cases;
the serialized parent uses270000ms for at most two such cases. The Windows
injected-fault case below runs in its own parent.

The third C3 case `clean-init publication reuses the gate-only admission refusal
for constructed .vida data` verifies the existing
`assertGateOnlyUnderInitAdmission` predicate rejects a non-gate `.vida` entry
before pending bytes, archive payload or Host DB changes. It does not claim a
valid activated project fixture. A supported legacy plan captures
`agent-runtime.config.v1.yaml`; its loader requires that source. These checks
prove the current source-selection boundary, not empty-inventory success.

The fourth and final C3 case `clean-init recovers real archive, initializer and
retirement lost acknowledgements` injects failures after two native archive moves, initializer pending-intent
write and no-replace metadata retirement. It also injects a failure before
the second archive move, after its intent is journaled, and before Host release. A real Host release first rejects a
bytewise journal change; the fixture restores only its exact injected bytes.
It also replaces the mapped project directory after native initialization, verifies a binding-mismatch refusal with the Host fence still held, and restores the exact original directory identity before retry.
A preexisting shared history contains a simulated prior-operation payload whose
exact bytes must survive the new operation and retirement; it does not establish
prior-operation metadata or terminal custody.
It observes the held fence and exact pending bytes, rejects stale resume and nonterminal retirement, and verifies a
completed archived file survives the next recovery. It resumes using fresh hashes
and retries exact retired metadata against the released Host row. One monotonic
case clock includes fixture allocation/setup, body, owned wrapper restoration,
close and retained-root recording. The whole-case acceptance ceiling is 180 s
on Windows and 120 s elsewhere. The harness allows 600 s for this fault case
and 180 s for ordinary clean-init cases. Check elapsed time independently.
The previous Windows run took147081ms before the additional recovery resume,
leaving under three seconds against the former150000ms limit. The new bound
was met on Windows at `ee0b31871` in 60.13 s. This does not establish product latency. Two Windows
runs of the two-fault fixture measured117327ms and
117616ms within the former120000ms ceiling, leaving under three seconds for host
variation. The adjustment applies to this case alone and does not establish
product latency. Use at most four named C3 cases and at most two per parent. A
Windows parent selects this case alone and allows210000ms including close/report
reserve; other C3 parents retain270000ms. The numeric wall remains300000ms. The constructed `.vida` case is third;
this injected-fault case is fourth.

Earlier apply-retire diagnostics timed out before JUnit and observed close.
Keep those results UNKNOWN. On Windows at `ee0b31871`, a fresh isolated
apply-retire run completed 44 assertions in 36.95 s and exited successfully
after 37.94 s. The [Task 3 record](../next-actions.md#runtime-task-3--залишкова-кваліфікація-clean-init)
identifies the evidence. This result does not explain the earlier timeouts.

Bun's timer can run late during synchronous fixture work. A PASS row after the
declared deadline is not time-budget evidence. Carry the same monotonic case
deadline through setup and cleanup, reject completion after it, and stop issuing
later setup operations once it expires. Establish cleanup ownership before the
first handle opens; preserve the original setup error and every close failure.
Keep a failed or expired root even when the body eventually settles. Opt-in phase
timings may diagnose setup, but nested timings are part of their enclosing phase
and must not be added twice or treated as a controlled benchmark.

The readonly consumer configuration observation case in
`tests/consumer-configuration-admission.test.ts` has a120s Source functional
bound for fresh fixture creation, the full project-upgrade precondition, its
plan and resume, observation assertions and terminal fixture-retention record.
Retain this fixture inside the test even on success; a delete begun before the
deadline could finish after expiry. The parent may retire it only after complete
passing evidence and native termination, under the existing cleanup contract.
One unprofiled completion
recorded plan4.14s, resume57.22s, observation108ms and full61.59s; it exited0
without timeout with complete capture and Job active0. The observation timing
is diagnostic, not a performance qualification. Retain the original FAIL/UNKNOWN
evidence and require fresh affected proof. This fixture bound does not close or
change the separate2s product operation responsiveness requirement.

Fresh consumer configuration and relocation test roots remain retained after
success, failure or expiry, with their actual root paths in the captured output.
Do not delete a whole fixture from a `finally` block that can run after an
uncertain operation. This retention rule changes no case or aggregate budget;
earlier cleanup cannot be treated as retained evidence or reconstructed proof.

Stopped-source writer setup reuses the existing in-process preparation helper
with the real Ledger, Bridge, admission and Source snapshot. Keep its public
writer issue and capture calls, and keep readonly fixtures at synthesis-only
setup. Each later writer uses its own Bridge and Source. Check the issued
requests against the synchronized journal, require each report to advance
the revision, and compare the complete observations again after resume.
Register acquired setup handles immediately; on failure attempt every
close in reverse order and preserve the original cause, including thrown undefined.
The native in-memory SQLite control proves constructor cleanup ownership only;
it is not a real bridge fault or persistence-recovery proof. Independent suspended
and complete wave-chain corruption matrices keep separate fresh fixtures and
the existing30s exceptions, all mutations, dual rejection routes and restoration
checks. Their split bounds individual cases; it does not promise a faster suite.

For initialization read-admission expiry, first observe a real pending retry
and unchanged receipt, guard/quarantine and Host images before the original5s
deadline. A serial test-local `Date.now` jump may then cross that deadline while
remaining below the30s quarantine; keep retry timers real. Attach rejection
observation immediately, drain the owned binding before restoring the clock,
and preserve both the assertion and drain causes. This proves deadline handling,
not elapsed quarantine. These expiry cases use the default5s case bound.
For cross-process binding, a real parent call under a held receipt lock provides
parent-body activation; child counters never substitute for that evidence.

For a functional SQLite lease-denial case, a test-local native exec wrapper may
set `PRAGMA busy_timeout=0` on the exact gate connection immediately before its
real `BEGIN EXCLUSIVE`. Keep the actual paired lease held, assert native BUSY,
no verifier call and unchanged persisted state, restore the wrapper, then release
the lease and prove a healthy retry. Preserve owned cleanup and failed fixtures.
This proves immediate lock denial, not the production busy-wait policy; tests
of that policy retain its real bound. SQLite documents the connection-scoped
handler and zero-disable behavior in its [busy timeout API](https://www.sqlite.org/c3ref/busy_timeout.html).

Direct Source final-assurance preparation uses a20s composite exception. It
requires fresh admission, the real writer reservation/report, two configured
validator reports, the dependent tester/delivery-proposal waves and persisted
packet publication. The passing fixture makes one actual authorized scoped edit
before reporting its writer result. Fresh preparation measured17.16s; its
controlled pre-assurance-CAS interruption and exact packet retry stay within the
same scenario. This method-boundary fault is not a crash or power-loss proof.
Typed passing reports are synthetic
caller-report inputs and do not establish native test execution or Runtime
acceptance. The separate public CLI preparation case remains intact.

Completed Source report's corrupted no-effect history probes reuse that existing
20s failed-final fixture bound. They stop after real admission, synthesis,
prewriter preparation and native writer completion, before final validation.
The three cases exercise a lost intermediate retry, conflicting parents and a
duplicate parent using one controlled Work-row corruption. Require exact raw
Host/Journal beforeimages, revision/digest CAS restoration and acceptance of the
unchanged original report afterward. Corrupted input is negative evidence only.
The initial synthesis stale-epoch probe retains the5s default; no outer budget
or frozen/mutation gate changes. Keep proof and decision filenames exclusive
across every slot within one fixture.

The Host correction-generation started-UNKNOWN integration case uses the existing
20s composite bound. It includes real admission, Initial Source continuation,
native prewriter preparation, protected writer reservation/issue, history denials,
atomic rollback, apply, connection reopen, resume, restore and cleanup. Its fresh
setup/inspect failure measured11.740s and the final corrected case14.058s.
Retain the real issued action, approval and unobserved outcome; execute no writer
argv or archived attempt. Keep the fresh root even on PASS. This explicit case
allowance changes no existing timeout, default5s, product2s target or300s/330s
coverage/stage envelope. It establishes functional repair, not outcome settlement
or power-loss durability.

The native legacy-frontier Host continuation case uses the same20s composite
cap for fresh admission, actual Mastra synthesis, exact Source-resource owner
release, a current configuration transition and Host/Journal persistence/retry.
It generates a task-only prewriter-free configuration before admission, then
restores the exact current template. Host, Journal and physical engine history
are genuine; only the external transition-verifier input is synthetic. It proves
the Host consumer, not endpoint formation/installation or Runtime acceptance.
An already-planned current wave is not a substitute for this legacy frontier:
the replacement requires the exact reviewer/developer index and completed-prefix
signatures. Keep existing phase, Source, lease/FIFO and CAS guards intact.

Initialization replacement-effect contention reuses the existing fresh-module
fixture for both injected errors and the real CAS reclaim guard. The real mode
delegates the original typed arguments to `replaceAtomicAsync`, checks one call,
typed cause, unchanged receipt and retained guard inode, and restores original
module exports in `finally`. It needs no extra Bun process or SQLite connection;
the separate two-process binding case remains the process-boundary contract.
Keep the replacement case under the default5s limit and preserve failed state.

The separate-process initialization describe's `beforeEach` has an explicit10s
cold-start allowance. Its two fresh Bun imports and Host DB opens stay sequential:
parallel DB opening encountered an active project-upgrade CAS quarantine. The
retained b07c5670 invocation exceeded the default5s during setup before READY;
it remains UNKNOWN, never Killed. This exception changes neither the5s test-body
default nor other hooks, each child's15s owner, or the900/930s mutation budgets.
Bun's [timeout contract](https://bun.com/docs/test/writing-tests#timeouts) kills
children when the uncatchable timeout fires; preserve the independent owned drain
and failure artifacts. Do not add retries or bypass the quarantine to pass setup.

The initialization-authority v2 integration case has an explicit10s exception.
It creates a fresh project, plans and completes the real bundle-owned upgrade,
then reads the selected v2 receipt and exact binding. This dependent setup and
readback phase measured6.144s within the15-case initialization selection; a
fabricated activation or receipt would remove the proof being tested. The
exception changes neither the5s default nor the5min aggregate coverage limit.

The activated-config closure case has the same explicit10s composite exception.
One real completed upgrade supports both a successful cached config load and
the subsequent schema-valid receipt-identity denial. It measured6.034s, retains
failed/expired fixtures and checks denial leaves receipt bytes unchanged. Do
not duplicate the complete upgrade just to give each dependent assertion its
own case; the default and aggregate limits remain unchanged.

Keep independent CLI denial scenarios in separate tests, each with its own
case budget. Dependent calls within one scenario share its parent budget;
do not restart that budget for each child. Splitting independent cases preserves
the per-test default; it does not prove faster execution of the whole selection.

The TaskSource public prepare-and-issue integration case has an explicit20s
exception: it checks two independently initialized public calls, current Source
authority, policy evaluation, persisted Host CAS, the prepared public result and
the issued wire result in one attempt. The related independent report/GAP/high-
risk cases retain the5s default.
This classifies the supported integration contract; it establishes no processing
speed improvement and does not relax the2s product target or freshness checks.

The delivered-work public interruption case has an explicit8s exception for
five dependent public calls: plan, intake-denied apply, interrupted apply, resume
and exact retry, with persisted UNKNOWN/fence checks between them. A phase probe
measured the complete sequence at5.56s and each phase below2s. The ordinary
three-call repair and body/cleanup regression keep the5s default. This allowance
preserves the composite contract; it claims no speedup and changes no product
target, protocol threshold or full coverage operation budget.

The unprepared-work recovery CLI sequence has an explicit8s exception. Its
diagnosis, public inspect, apply, connection reopen, exact lost-ack retry and
changed-request denial depend on the same persisted attempt. A complete5s run
and the isolated case both exceeded the bound; the isolated sequence reached
7.23s. Keep every freshness/CAS, original-evidence and no-effect assertion.
The fixture cleanup deadline starts at case entry and uses the same8s bound.
The observed inspect phase exceeded2s in that isolated run; its product latency
target remains an open optimization, not a relaxed gate. Independent recovery
denials and all ordinary CLI children keep the5s default.

The read-only replacement report integration case has an8s exception, reduced
from30s. It activates one real persisted replacement, rejects three corrupt-plan
variants without changing Host/journal/plan/outcome bytes, then publishes the
valid report and denies the stale CAS retry. The measured complete case was5.29s.
Keep the activation and each fresh persisted read in the same scenario. The
independent public inspect/plan/apply/resume and malformed-generation matrix
now use separate fixtures with the5s default; the legacy v1 case also uses5s.
These changes establish per-case bounds, not faster total suite execution.
This in-process Source CLI fixture creates directories through the real configured
path bindings and retains real policy, configuration, source scope and SQLite.
Its copied package Source/test/tooling/dist trees were unused by the executing
Source CLI and are removed. This sparse fixture is not native delivery or a
Source-unavailable Runtime qualification.

Source-correction fixtures share the test-only `captureSourceBeforeimages` owner.
It delegates one unchanged snapshot capture and retains private returned-byte
images for serialization, removing the later package-wide reread. Those bytes
describe capture A, not a later CAS observation. Preserve the order A, delivery
apply, beforeimage serialization and Source correction, plus every independent
production capture B and its fresh executable inventory. Reject missing entries
or capture failure before publication. Check stable one-read, fallback two-read,
drift, absence, canonical membership and independent later captures.
Borrowed readers can reuse a mutable Buffer. Snapshot fallback and configured
context pin the first bounded image before asking for the second, then compare
and hash that image. Test same-buffer mutation between reads and across paths.
Native readers already returning private buffers need no additional copy.

Parameterized cases need distinguishable actual reporter titles. Check the
selected Bun output, not format documentation alone. The numeric terminal-status
matrix uses named object rows with observed working `%j`; labels distinguish
null, NaN and infinity despite JSON encoding them as null. This observation does
not establish that every other placeholder or existing case is defective.

Public CLI test helpers prepare the existing pinnedEnvironment before launching
the child. This avoids loading operation modules again through cache-routing
self-reexecution. Preserve caller environment overrides and the existing child
budget, terminal-outcome and UNKNOWN predicates. Cache preparation grants no
project, thread or trusted initialization authority.
The cache-routing fixture sets `TMPDIR`, `BUN_TMPDIR`, `TMP` and `TEMP` to its
owned scratch for native children. Its intentionally unset Bun cache still exercises direct
entrypoint cache routing; the temporary-directory control changes neither the
cache contract nor child-outcome custody.
When the ordinary trusted stage is enabled, its existing cache fixture root is
inside that stage's fresh scratch. Before publication, the stage checks the
fixture's existing launch, terminal and raw output against the expected direct
invalid invocation and the image's captured `bin/run.ts` digest. It binds the
observed terminal to the already validated coverage run and image; absent,
aliased, incomplete, foreign or UNKNOWN evidence denies publication. This
checks the direct terminal result, not hostile-descendant containment.

The shared uninitialized run fixture latches UNKNOWN for its selected root
before invoking caller cleanup notices. Its single close owner retains and
reports the root during both the direct control and afterAll. An inert timed
child's passing UNKNOWN assertion does not clear that latch or permit deletion.
Keep unrelated roots under their existing caller-owned cleanup contracts.

Recovery request comparisons use an independent model from the validated
pre-inspect Host snapshot and declared fixture inputs. Calling the same
production builder as both public path and test oracle duplicates work and can
share a defect. Bind all expected fields, versions and seeded maintenance state;
retain fresh post-call no-effect snapshots. Reuse a prior fixture snapshot only
across preparation that cannot change those rows, never as live authority.
Time public operation returns separately from oracle and witness work.

For callable CLI diagnostics, pass the supported local exit recipient to main
and assert its exitCode. Do not mutate the test process exitCode and restore
undefined. A qualified Bun probe left1 after that restoration, despite all
case assertions passing. Require the actual terminal command result as well as
the reporter counters; zero failed cases alone does not establish suite PASS.

On the qualified Bun 1.4.3, a local inert control showed that `[test] timeout`
in TOML did not enforce the requested timeout; use the CLI option. Another
control showed `--bail=1` skips preload `afterAll` finalization on first failure.
Do not enable bailout in final coverage or admit a missing process receipt.
The concurrent-body bail control emitted a zero JUnit assertion count despite a
causal Bun matcher event. It remains unproven under the current strict classifier;
do not infer Killed from the body event alone or confuse this with the separately
qualified zero-count Node assertion case.

The launcher and ordinary test phases have no implicit aggregate deadline. Explicit caller, case, probe, repair, installation and cleanup bounds still apply. Do not turn an unbounded duration into an infinite native timeout value.

The coverage test producer inherits stdout/stderr into its caller-owned log;
the explicit user-selected global operation deadline is five minutes
(300000ms), with no in-memory
output ceiling. An interrupted iteration remains UNKNOWN and cannot admit
final coverage or mutation results. Keep its CLI
`--timeout 5000` per individual test and documented case overrides. Temporary
controller destinations must remain outside the editable repository target;
do not set TMPDIR to a directory inside that target for the full suite.

### Parallel testing: current status and required contract

Linux campaign and stage launchers retain the outer Tini subreaper and use
`bwrap --unshare-pid --as-pid-1` with Tini as the sandbox's PID 1. The inner init
reaps namespace descendants; the outer init owns the launcher during termination.
Do not run Bun directly as PID 1 or infer detached-child closure from the outer
process group alone. Native campaign controls prove namespace init identity,
exit0, nonzero exit, SIGTERM and timeout with a detached ready child, then check
its unique kernel comm for absence among both live and zombie processes.
Missing Linux isolation tools leave native qualification open; a skipped control
does not establish it. Preserve native signal, timeout and capture outcomes.

Parallel test execution is allowed only as bounded multi-child assignments
under this contract; runner flags alone never qualify it. This section is the
agreed contract and qualification ladder, not evidence that any selection is
production-qualified today. The sanctioned architecture is the archived design
at `ed5062a37953769265f761482f0b83b72d9b8ed5` (read with `git show` before any
runner or eligibility change; both files under
`.agent/work/core-runtime-reactivation/`): one owner seals one captured input
snapshot and one deterministic assignment plan (explicit `./` paths, shard IDs,
resource reviews), launches at most two direct Bun producers initially, and
validates receipts and merges counters once globally. Each child stays serial
internally (`--parallel=1 --no-isolate`, `--timeout 5000`; no global
`--concurrent`, `test.concurrent`, or concurrent describes), and per-shard
timeouts never reset the global deadline. Every shard owns disjoint
coverage/JUnit/log/receipt/temp outputs under its run/shard root, with aliases
and collisions rejected before launch. Admission requires one valid terminal
receipt per shard joined by run/shard/PID; missing, duplicate, stale, foreign,
or incomplete evidence denies admission and retains serial fallback. Native Bun
worker/JUnit merging, aggregate counters without shard receipts, and partial
reporter rows never substitute for this admission. The deployed serial v2
run/v1 receipts and the pure `tooling/coverage-shard-plan.ts` scheduler remain
the serial fallback grammar, not parallel activation by themselves.

Eligibility is per selection, never global: a complete current
`VidaCoverageShardEligibility/v1` review bound to captured Source/test/tool/
config/runtime/platform/provider/owner digests (below), canonical resource IDs
with no sharing across concurrent assignments, and shared-resource or
global-exclusive files serialized within one assignment or a later wave. A
single large test file distributes only at file granularity until a
case-identity-preserving domain split qualifies it: capture registration
identities first, move each case once, and preserve names, callbacks, arguments,
assertions, timeouts, and fixture semantics. Qualification ladder per selection:
the existing fixture pilot, then a measured same-scope pilot (complete serial
baseline vs. a two-child run over the identical sealed selection with equal
registered/pass/fail counts, joined receipts, bounded resources, and no
surviving descendants), then production qualification on an authoritative
current resource review with complete PASS receipts. Producer bounds rise only
stepwise, each step on fresh evidence. Until a selection is production-qualified
its maintained command defaults to serial; historical baseline execution stays
serial after qualification. Duration weights replace path/index tie-breaks only
after complete same-scope per-file timing evidence.

The target is one final-check owner, one run/reservation, one captured input
snapshot and instrumented map set, and initially two direct Bun producers.
Prepare the Babel inventory, associations, reviewed scenarios and digests once.
Reuse captured bytes/maps across shards; validate and merge globally once.
Do not add per-worker full AST/scan/hash passes, competing full suites or tests
in build/install. Preserve existing exact coverage, frozen CC/CRAP, function
correspondence and assertion-confirmed Killed gates. Static links, execution,
coverage, assertions, properties and mutation remain distinct evidence.

Each assignment batches explicit `./` test paths in one serial Bun child with
`--parallel=1 --no-isolate` and `--timeout 5000`. A shared-resource file may run
after another in that same assignment. This requires serial test bodies too:
global `--concurrent`, `test.concurrent` and concurrent describes invalidate the
initial assignment contract. Mocks, clocks, environment and module ordering need
their own review; fresh filesystem roots do not prove global independence.
Batch resource-free files to retain import/JIT reuse rather than starting a
process per file. Balance file counts with stable path/index ties initially;
use duration weights only after complete same-scope per-file timing evidence.
Partial reporter body sums are not those weights or proof of speedup.
Partial PASS/FAIL rows may appear in a dated progress record only with their
incomplete scope and terminal FAIL/UNKNOWN status. They establish neither final
suite success nor coverage, CRAP or mutation admission.

Seal shard invocations to the approved serial argument grammar, including
explicit assigned paths and captured configuration/preload/report destinations.
Name filters, discovery filters, retries/repeats, bailout and unknown modifiers
cannot qualify the complete assignment. A name filter is valid for a separately
labelled focused development check only. Loading every assigned file and exit0
do not prove that every intended test body ran.

For the v3 contract, bind the effective child environment through the shared
environment-digest owner. Missing NODE_ENV and TZ use Bun Test's documented
defaults `test` and `Etc/UTC`; explicitly supplied values remain bound. Apply
defaults before the final canonical key sort. Qualified serial
`--parallel=1 --no-isolate` children expose both BUN_TEST_WORKER_ID and
JEST_WORKER_ID as `1`: seal and verify those values rather than ignoring the
keys. Worker1 is local to each child and cannot identify a global shard;
use the run/shard/PID receipt join. Nonempty ambient BUN_OPTIONS denies this
contract. Do not log raw environment values while diagnosing hash differences.

The review-base environment digest is separate from the exact child digest.
Only the current maintained wrapper, without an opaque parent budget, emits
`--wrapper-review-clocks` together with a fresh bounded clock-policy tuple after
discarding ambient claims. The tuple binds the actual generated budget/deadline,
original caller and ancestor ceilings, effective maximum and30000ms reserve.
Review normalization requires explicit wrapper opt-in and full tuple consistency;
direct invocations, missing/malformed claims and opaque budgets use exact hashing.
Original absolute expiries, diagnostic flags and unknown env keys remain bound.
This is cooperative consistency, not authentication or execution authority.
The final owner retains actual Source wrapper issuance evidence; an internal
flag or internally consistent JSON alone is not that evidence. Native inert
wrapper/direct controls qualify this routing without running a second suite.

Eligibility binds captured test SHA plus the source/test/tool/config/runtime,
platform/provider and package-owner review scope. Source or dependency drift
invalidates unchanged-test reviews too. Omitted reviews default to singleton
exclusive waves; stale, duplicate, foreign or malformed reviews deny planning.
Current selections containing `tests/configured-context.ts` capture the actual
consumer configuration origin and physical root identity in execution scope.
Pass that captured root to the current child; relocating a test snapshot must
not change its configured root. Reuse the successful loader's source digest,
not the canonical semantic config digest. The final validator resolves its
expected root from the caller and denies missing, stale or foreign claims;
report metadata grants no filesystem or execution authority. This binding opens
no workspace database and does not activate parallel eligibility.
Use canonical `namespace:<64 lowercase hex>` resource IDs derived from already
captured physical-owner identity, not alternative raw path spellings. The pure
scheduler performs no filesystem discovery. Resource IDs shared by concurrent
assignments are forbidden. A file joining resources from both assignments starts
a later wave. Global-exclusive files run alone between settled waves.

The pure `coverage-shard-eligibility.ts` resolver decodes an explicit
`VidaCoverageShardEligibility/v1` review envelope. It compares Source, tests,
tools, configuration, runtime, base environment, Bun version, provider, platform,
architecture and physical package-owner digests. The initial launch seam accepts
only a complete current selection in one nonexclusive wave of at most two serial
assignments; missing, stale, malformed, historical or multiwave reviews retain
serial fallback. No caller may manufacture empty resource rows. The existing
native fixture pilot exercises this seam. The maintained current runner reads
`coverage/bun-unified/shard-eligibility.v1.json` once through the qualified verified
reader before output allocation; unavailable, malformed or stale reviews retain
serial fallback. The scope builder reuses captured configuration digests and the
observed consumer origin, runtime hash, environment and physical package identity.
It does not reread configuration, invent resource reviews or grant eligibility.
Treat the consumer loader's `source_digest` as bounded opaque provenance:
legacy origins include the configuration filename prefix, while activated
origins hash their complete activation/history/input/receipt binding. Carry its
exact value into the fingerprint; only derived scope and physical-owner hashes
have the bare64-hex contract. The existing loader recapture owns freshness.
Inert runner fixtures copy the real eager CLI/provider/source-identity closure,
without substituting constants or weakening product readers.
An authoritative current resource review and complete production qualification
remain pending. A retained fixed-path artifact may belong to older inputs;
its existence does not make its rows eligible for the current captured scope.

Launch preparation and report admission share the canonical output-layout owner.
Prepared child temporary directories are distinct run/shard children outside the
editable package, including when a temporary fixture package shares their parent.
Bind the external root in `shard_temporary_root`; keep absent-field compatibility
for existing v3 fixture receipts. Validate the layout and effective serial argv
before creating outputs or launching children. Seal the reviewed base environment
separately from each child's effective environment; diagnostic environment switches
can change resource ownership even when test bytes are unchanged.

For current run/v3, the aggregate-free `VidaBunCoverageReport/v2` wire contract
contains sealed Source maps and process/terminal receipt references, with no
top-level `coverage` or historical admission fields. Unknown wire keys fail
closed. The final validator checks the same provenance, snapshot, map, selected
union and counter rules, performs the checked merge and returns it separately as
`CoverageResult.coverage`. CRAP consumes that transient checked map. The raw report
and zero-seeded canonical maps cannot substitute for it. Report/v1 retains its
persisted aggregate comparison, including established v1/v3 fixture compatibility
and historical readers. Without a qualified current artifact the live producer
remains serial report/v1. The opt-in v3 route reuses the same capture, transform,
supervisor and final validator: parent-owned log descriptors are closed after
direct accounting, and the report assembler joins actual successful native PIDs
to strictly decoded process receipts. It emits report/v2 without a producer
premerge. Fixture acceptance alone does not qualify a full production run or
establish numeric evidence.

Module mocks, clocks and environment changes confined to a serial child do not
alone establish a conflict between producer processes. Trace active guards and
restoration, including unresolved failure paths. A randomized child under a
shared temporary parent is distinct from a fixed output or destructive parent
cleanup. Ordinary SafeRepositoryAccess config/Source reads can create CAS locks;
batch callers of the same physical consumer root in one serial assignment.

Private consumer roots do not isolate runtime package resources. Package identity,
schema and template reads may still use one executing package root and read-side
CAS locks. Keep the shared runtime-package owner resource until package-only
verified reads and actual overlapping-reader controls qualify. Preserve mutable
consumer/Source readers, identity/freshness/bounds, authorization, CAS, recovery
and durable writes. Package copies alone do not redirect module-derived roots.

Treat child elapsed clocks as local evidence. On qualified Bun1.4.3,
`process.hrtime()` has a process-relative origin; timestamps from different
children cannot establish interval overlap. Bun documents `Bun.nanoseconds()`
as process uptime too. Measure the pool from its coordinator, and require
causal evidence at the actual read boundary before claiming read overlap.
Two READY/GO handshakes, simultaneous process lifetime or successful native
reads without writes qualify only their stated coordination/correctness checks.
Keep the package resource shared until the stronger overlap and affected-caller
closure checks qualify; do not force a green timing assertion with sleeps or
retries.

The Linux package-reader control additionally parks both real readers inside a
`readSync` interposition after matching the opened schema descriptor. The
coordinator releases either read only after observing both boundary entries.
This proves concurrent pending verified captures at that JavaScript descriptor
boundary; it does not measure overlapping kernel syscalls. Keep the common
package resource until the remaining caller closure and eligibility review.
For late renewal caller tests, initialize the real Mastra bridge journal through
its producer owner. The absorption helper's minimal journal omits Source scope
and cannot reach the late schema fence. A successful renewal advances Journal
CAS while preserving its payload and digest; assert these separately.
The Linux late-renewal case in `tests/runtime-package-access-reuse.test.ts`
has an explicit30000ms exception covering real producer bootstrap, renewal and
awaited close. Keep the ordinary5000ms test default. This control requires the
real producer-bound Source journal; the minimal admission journal fails before
the late schema read. Do not substitute fabricated journal postimages. Its
exception is not a product latency qualification or an increase to the complete
coverage300000ms budget. Keep the same allowance in the fixture retention
deadline. A timed-out async body may continue owning spies; stop the affected
pool on failure, retain its root, and await terminal observation before any new
pool. Neither timeout nor a sent signal proves effects are quiescent.
Project-split rebind caller checks reuse an already activated upgrade fixture
after its original assertions. Supply the consumer selector prerequisite as
explicit isolated fixture data, not installation evidence. Let the public planner
create its own canonical operation directory; precreating it hides path defects.
Bind authored target validation to the loaded baseline's configuration source,
retain source-mismatch denials, and compare selector/config/receipt/activation
bytes, database rows and operation bytes around a schema-drift denial.
For reader instrumentation, count raw accesses by resource path independently
of diagnostic labels. Verify the expected labels on native verified captures and
bind their actual bytes to the caller's persisted digest. A declared supported
provider missing verified capture fails qualification; unsupported providers keep
the original semantic assertions with an explicit qualification gap.

Local installed-layout rebind fixtures copy the four schemas used by the
historical fixture from the executing package into each fresh root. Keep
full Source inventory and external bundle selection independent of this
subset. A case exercising another installed schema needs its real bytes.
Profile and retained-asset cases that exercise specific files can use the
historical Source subset. Full Source setup still covers the executable
inventory, the retained transition reader and the initial delivery case.
The full paired release publication case owns the destructive install and
receipt probes. Callback cases verify a real install and its receipt before
testing their own mutations.
Rebind seed setup rereads both schemas and validates both records before
inserting rows. It keeps one compiled validator pair keyed by the decoded
schema texts. A WorkState change invalidates both validators because the
ledger compiler shares the WorkState schema registry. A ledger-only change
rebuilds the ledger validator with the current WorkState schema registered.

Shared fixture helpers export an explicit hook-registration function; each test
file calls it once in its own top-level or owning suite scope. With
`--no-isolate`, imported modules are cached across files: a module-level
"already registered" guard can leave later files without their hooks. Keep
shared helper definitions reusable while registering each file's hooks locally.
Qualify this with two explicit test files in one serial child, checking that both
files receive setup/cleanup; a one-file pass is insufficient.

For queued Initial Source TaskSource setup, reuse
`tests/helpers/queued-initial-source-tasksource-fixture.ts`. Its separate native
policy adapter shares the owned database without replacing the configured
writer verifier. Keep each caller's assertions and hook registration local.
A queued own request has no issued action; a peer's issued UNKNOWN action must
remain unchanged while the configured writer is reserved. Never clear that
action to obtain a positive checkpoint path.

For corrective TaskSource resource extension, retain the real failed-final,
corrective authorization, native engine suspension and current source-lease
producers. Verify production writer and TaskSource policies in independent
fixtures under their existing20s bounds. An issued proposal remains unexecuted
and its root retained. A v2 terminal-attempt witness must survive a native later
Work CAS and reopened reader; changing a retained result with a recomputed row
digest must fail the prefix check, followed by exact restoration and complete
database equality. Keep foreign/missing/active witness denials and unchanged v1
controls. A full stage is still required before claiming new covered counters.

Route every asynchronous fixture operation, including preparation and recovery,
through its existing pending-call owner. While a call remains unresolved, retain
its root and the shared PATH/native-runtime/mock state it may still consume.
Prevent another case from entering that same shared state. Restore state only
after terminal accounting permits it; retaining the directory while resetting
process state is incomplete custody. Verify both pending retention/next-case
denial and settled cleanup without wrapping or duplicating the scenario matrix.

Direct-producer termination and coverage-reservation release are separate from
resource-wave advancement. Apply the exact existing direct reservation predicates.
The run has one acquired reservation, released once by its owner only after all
launched direct producers are accounted for under those predicates. An unknown
or unobserved producer keeps the shared reservation held despite passing siblings.
An exact not-started result accounts only for its own launch, never another child.
A successor also needs reviewed descendant/effect quiescence for resources it
will reuse. Direct PASS/exit, a released lock, missing PID/marker or issued signal
cannot establish this. Missing custody proof stops successors and retains UNKNOWN
evidence. Never retry an uncertain operation under another ID.

Every shard owns disjoint physical coverage/JUnit/log/receipt/temp outputs.
Reject aliases, output collisions and writes into the shared immutable snapshot
before launch. Bind run/shard/PID, exact argv/cwd/env, global inputs and local
assigned tests in the new protocol; preserve serial readers. Admission requires
exact disjoint assignment union, exact assigned-input load evidence, no sibling
claims, and valid process receipts joined to known successful supervisor outcomes.
Child counter evidence may be sparse: validate every observed source key against
its exact canonical map entry, deny foreign keys and invalid counter shapes,
and check safe-integer sums. Seed the global result once from the full captured
map; require the merged domain to equal the complete expected Source set. This
does not require every shard to load every Source. PASS siblings cannot mask missing,
stale, duplicate, foreign, failed or UNKNOWN evidence.
An absent Source key adds no counter increments; an unloaded seeded Source keeps
zero counters and still faces every exact coverage gate. Absence cannot replace
required receipt or loaded-module evidence; retain existing per-process checks.
Every child counter-map key, including a zero-valued map, requires its matching
Source path/digest in that same child's validated `loaded_inputs`. Apply this
guard to serial and versioned reports before merging. A global zero seed alone
does not claim a child loaded that Source. Synthetic fixtures derive load rows
from their actual captured Source/maps rather than a separate hand-written list.

#### Shard output qualification

Record a bounded pilot's separate dispositions for exact test selection,
v3 run/v2 process receipt and terminal joins, physical output custody, checked
counter merge and resource reuse. A passing receipt/merge check does not close
the output or resource disposition. Keep the synthetic fixture scope explicit.

Declared disjoint `log_file` paths are not evidence of captured child streams.
For the native output pilot, emit distinct controlled stdout and stderr markers
from each real child. Check that each bound physical log contains its own
markers and no sibling markers, alongside the existing output-role, alias and
collision controls. An inherited shared parent log retains diagnostics but does
not qualify separate shard logs. Do not manufacture logs from expected strings
or substitute preload output for observing the actual producer streams. Silent
ordinary tests need no artificial output; these markers qualify the routing.

Choose one existing validation/merge path for a pilot: direct shard-evidence
validation plus checked sparse merge, or the report-validator path. The v3 report
validator itself validates joins, performs the checked merge and compares it to
reported counters. Do not add a preceding merge solely to repeat that same pilot
check. Preserve the required report-counter consistency comparison.

The current serial supervisor inherits stdout/stderr by default. An internal
prepared invocation may supply a caller-owned writable `log_fd`; its caller opens,
holds and closes that descriptor. Validate the actual captured descriptor before
any group launch, including an accessor that changes during copying.
The bounded native v3/v2 fixture qualifies separate stream routing, receipt/PID
joins and one sparse merge. It does not qualify production shard integration,
resource successors, read-boundary overlap or global numerical gates. Current
commands remain serial; successors need the separate descendant/effect proof.
Its25s test exception observes the whole two-child group and owned cleanup under
one20s preparation/producer budget; each child retains the5000ms test default.

Negative controls preserve the valid prerequisites of the targeted guard.
Adversarial receipt fixtures preserve prerequisite rows and sibling receipts
while changing the targeted claim and its dependent custody rows/hashes. Assert
the intended denial boundary; an earlier load, decoder or Source-freshness error
cannot qualify a later ownership or counter guard merely because the request
was rejected. Keep the real drift denial as a separate assertion when isolating
a later low-level guard with a current-snapshot verification callback. That
callback does not establish authorization of the original candidate or public
route acceptance. Check unchanged authoritative state after each denial.
Malformed output-role sets still need an explicit structural denial.

The maintained coverage aliases launch the repository adapter
`../../tooling/agent/run-coverage.ts`, which calls the existing coverage owner
through the pinned bootstrap, with one300000ms outer wall allowance beginning
before package checks and runtime resolution. Stricter caller limits remain
ceilings; supplied budgets cannot bypass malformed-duration validation before
version probes. Other developer commands retain their existing default budgets.
The launcher recognizes only these exact supported entries after resolving
relative and absolute path aliases; path spelling cannot bypass the coverage
wall cap. Do not broaden this to arbitrary suffix matches.
The runner reuses the inherited monotonic allowance, reserves30000ms for
terminal/report work and runs one current typecheck under its acquired lock before
one capture, which prepares selected internal SDK inputs. SDK formation,
producer and CRAP launches spend the same remainder;
CRAP also retains its300000ms upper bound. Check the remainder between CPU
phases; the pinned parent supplies the hard bound while a synchronous phase
cannot service a timer. An outer timeout remains UNKNOWN and cannot prove
descendant/effect quiescence or successful reservation cleanup.
Historical selection shares the entry budget but skips current typecheck and
keeps its original fixture, serial argv and reference-admission contract.
Current serial tests use explicit `./` captured paths to avoid snapshot-copy
discovery. The current serial producer uses the async direct-accounting owner.
The opt-in one-wave shard receipt/output route is implemented; its complete
current resource review and production qualification remain pending. No
successor resource-wave integration is enabled.
Spent allowance prevents launch; native timeout0 may disable a timeout.
Per-test5000ms defaults and justified case overrides remain separate. Mutation
is separately invoked; the five-minute target does not qualify its whole campaign.

#### Direct-producer accounting before resource reuse

For async supervisor work, record each prepared invocation's shard ID, whether
launch was attempted, observed PID/status/signal/error, direct terminal proof
and group reservation disposition. Validate and snapshot the complete bounded
invocation group before launching any child. Reuse the existing execution budget;
check its remaining allowance immediately before each launch. Never create a
new deadline per sibling or wave. Await accounting for every attempted sibling,
including when another launch fails or its allowance is spent.

Current serial and v3 producers atomically preserve the actual parent group in
`processes/observations/supervisor.json` before later budget/report checks or
caller log closure can fail. This diagnostic is separate from child receipts
and numeric reports. It grants no measurement success or resource advancement;
failed persistence still fails the run and retains actual direct accounting.

The retained manifest also records an actual current serial-fallback decision
in `execution_scope.shard_eligibility`: status, owner-provided reason and
available artifact/review-scope hashes. Prepared and historical paths retain
their existing shape. This explains a denied plan; it grants no parallel or
numeric admission. Prepare the review and launch from the same caller origin:
`PWD` remains an exact environment input even when the launcher sets child cwd.
Reuse already captured rows to diagnose mismatches; do not relax environment
binding or recapture a full inventory just to compare two scope fields.

| Observation                                                                     | Direct reservation disposition                                             | Measurement and resource reuse                                                              |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Qualified positive PID with observed direct terminal exit or signal             | May account for that producer only                                         | Nonzero, signal, timeout or error denies success; descendant/effect proof remains separate. |
| Qualified synchronous PID0/null status/null signal/ENOENT                       | Accounts only for that exact not-started launch                            | Retain UNKNOWN evidence; no resource-quiescence claim.                                      |
| Async missing PID with ENOENT, including close status-2                         | Unaccounted under the existing predicates; retain the acquired reservation | UNKNOWN. Do not rewrite it into the synchronous tuple.                                      |
| Shared allowance exhausted before an attempted launch                           | Record unattempted; adds no launched producer to account for               | No measurement success. Earlier attempted siblings still require accounting.                |
| Direct producer exits while a descendant remains live or effects are unresolved | Direct accounting alone may permit reservation release                     | `resourceSafeToAdvance=false`; stop resource successors and retain evidence.                |

Preserve raw observations and distinguish a recorded error from a qualified
terminal proof. For an acquired group reservation, release once only when every
attempted producer is accounted for and every unattempted launch has explicit
budget-spent evidence. This permits release of an already acquired reservation
for a group wholly unattempted due solely to observed budget exhaustion. That
fact proves neither a successful run nor safe resource reuse. An unexpected
error without qualified accounting does not satisfy this rule.
Do not acquire or synthesize another reservation to evade an
unaccounted attempted launch. Issued kill/unref requests are not terminal proof.

Qualify changes with bounded native controls for two producers, nonzero exit,
timeout with a still-running sibling, signal, async no-start ambiguity, spent
prelaunch allowance, invalid descriptors before any launch, and direct exit with
a live descendant. Keep FAIL/UNKNOWN roots and logs. READY/GO markers prove only
their stated coordination; missing markers or PIDs do not prove quiescence.
OS capability documentation or writable cgroup mounts do not qualify a provider:
verify actual owned creation authority before launching its control children.

The async foundation has focused static, native direct-producer and current
serial caller qualification. Its internal one-or-two-invocation controls do not
qualify a complete shard selection or descendant/effect quiescence. Keep current
coverage serial unless its complete current review admits the sole initial wave;
historical execution stays synchronous. The successful one-wave producers may
feed read-only receipt admission and CRAP without claiming resource advancement.
No successor test producer is launched; `resourceSafeToAdvance=false` remains.
Actual UNKNOWN/failed/unaccounted producers deny report success. Resource
successors and a quiescence provider remain pending.
Retain an actual timed-out control's UNKNOWN run after successful assertions;
passing the classifier test is not permission to erase that run in teardown.

Qualify pure assignment controls first, then bounded two-file/failure pilots
through the existing explicitly untrusted synthetic-fixture owner. A pilot proves
fixture behavior/receipt mechanics, not full trusted Source coverage or protection
against adversarial in-process test code. Compare serial and parallel over the
same immutable inputs/pin/maps/resource scope, with distinct run IDs and outputs.
Record actual wall/test-file tails, memory, child count and retained roots.
Stop expansion on custody, provenance, collisions, lost cases/assertions or resource
regressions. Split large files by domain only with exact case/name/test-ID lineage,
reviewed associations and fresh owned roots/DBs per case. Expand opt-in contours
before one complete current selection; publish verified correction packets.

For fixture teardown after asynchronous bodies, completion alone is insufficient:
a timed-out body may reach its final assertions later. Permit removal only with
successful completion and a finite, unexpired monotonic case deadline checked
after owned connection cleanup. Retain/report incomplete roots, attempt all
owned closes, and preserve both body and cleanup errors. Native Linux missing
file errors may expose a proc-fd leaf path; distinguish provider details from
required configured-context diagnostics and keep exact denial/no-effect proofs.

Composite runtime-config Source-repair cases use `withRuntimeConfigFixtureCase`
with the same bound passed to Bun. The helper enrolls each fixture root at
creation, so teardown can retain a still-pending body even when its individual
CLI calls have settled. Guarded cases are serialized; another guarded case
cannot begin while one remains active. Cleanup checks the case deadline again
after closing its governance-inspection database and before removing the root.
An expected-timeout child control must prove the child failed, its body was
unsettled and its root survived teardown. That control is not a passing timed-out
case, a coverage result or permission to remove the retained fixture.

New automatic-work-admission cases use withAutomaticWorkAdmissionCase and its
enrolled createFixture factory. Register retainPendingAutomaticWorkAdmissionCase
in the file's afterEach hook. Guarded cases are serialized; pending teardown
marks/reports retained roots without closing a database still used by its body.
After settlement, synchronous deferred cleanups run in reverse ownership order,
preserving body and cleanup causes through completeOwnedCleanup. Retention is
checked after native close against the same case deadline. Use an enrolled
fixture when preparing admitted work, so setup does not take a second close path.
The cleanup helper returns normally after successful cleanup. A catch that only
stores the body/assertion error must explicitly rethrow it afterwards; a pending
throw through finally resumes by itself. Do not add passing behavioral probes
between cleanup and that rethrow or change the helper's finally contract.
An unresolved body keeps database cleanup unproven even when its process exits;
retain its root and native failed outcome, never relabel it PASS or Killed.

The boundary case that completes a fresh ordinary assignment through a real
admitted local store uses10000ms for both Bun and its fixture-case owner. Measured
disk-backed phases were1362ms admission,1516ms composition,855ms preparation and
3925ms dispatch/completion (7667ms total; another run8389ms). Its real live lease,
config/authority checks and persisted claim/completion remain coupled; splitting
them across tests would share issued state. This is a single integration-case
exception, not a product performance acceptance or a new default. The immediate-
provider dispatch cost remains an optimization target. Other tests retain5000ms;
coverage/mutation campaign and product operation budgets are unchanged.

The protected-completion case in interrupted-source-retirement.test.ts uses30000ms
for a genuine public prewrite, issue-wave and native-result acknowledgement.
The reused issued-source setup measured8.503s and the new case8.715s
(9.69s for its command including module setup).
It verifies foreign/stale rejection, durable completed/applied state and replay
denial through the real store. Its separately owned Mastra journal remains
unchanged by the kernel acknowledgement. This bounded integration exception
does not change the5000ms default or the300000ms coverage campaign budget.

The protected public-issue entry-abort case also uses30000ms. It shares the
genuine prewriter setup, injects failure before the real effect begins, proves
durable abort, and rejects replay of the spent approval. The measured body is
9.849s (10.865s owned command). Prepare this case before issue through the same
fixture owner; restore workspace-scoped prototype spies before replay and owned
cleanup. The ordinary issued-fixture wrapper retains its required reservation.

[Bun lifecycle documentation](https://bun.com/docs/test/lifecycle.md) places
`onTestFinished` after all `afterEach` hooks and excludes concurrent tests.
Its documented callback supplies no test-success status. Neither this callback
nor reaching `afterEach` proves successful assertions, absence of pending work
or permission to delete. Require the existing explicit success/deadline/custody
evidence; record unsupported legacy cleanup as a gap until qualified. Hook
registration controls alone do not establish failure-retention correctness.

The upgrade lifecycle owner registers cleanup per case with `onTestFinished`,
not a file-wide sweep over other cases. Its finite monotonic cleanup deadline
matches each original test bound; expired completion and failed removal retain
custody. Direct effect controls qualify own-root removal, foreign-root survival
and expired retention without depending on finish-callback order. This does not
qualify concurrent bodies. Case-local read counts/timing use explicit
`AsyncLocalStorage.run` inside existing test bodies; native deferred/late-read
controls qualify call-time attribution and missing-context denial. Module/prototype
interceptors, cross-file lifetime and natural-age overlap remain pending.

Qualified Bun1.4.3 reproduces [upstream #44552](https://github.com/oven-sh/bun/issues/44552):
zero-parameter asynchronous hooks registered while an ALS frame is active can
be misclassified as done callbacks. An inert native probe shows `ALS.exit` at
registration still fails. For the two affected post-finish afterimage observers,
use the documented explicit done-callback form, forwarding both async success
and rejection, without returning a Promise or increasing the hook timeout.
Keep test registrations and owning cleanup registration outside the ALS body.
Actual changed-stage and natural pre-effect UNKNOWN cases qualify this workaround;
hook success does not grant fixture disposal or concurrent eligibility.

Close admitted workspace/Host database handles through
`closeWorkspaceDatabaseWithAdmission` or the owning store/ledger/fixture close
method. Raw SQLite `.close()` does not release the paired storage-admission
gate lease. Keep the source-close then gate-close order and retain failed or
uncertain fixtures under their existing custody owner.

For TaskSource resource-history regressions, keep request/preparation, native
Work/Ledger CAS and receipt persistence in the same workspace DB. Use native
Ledger and late action faults to prove rollback, then a healthy exact retry.
Read immutable initial-source lineage through its atomic Host view. A checkpoint
is trusted Host read output bound to the current Work and receipt; it is not
public ingress or writer authorization. Test absent, stale, foreign and corrupt
proofs without weakening the original bare-receipt join. Use the maintained
awaited rejection helper before inspecting or closing the fixture.

Failed native closes retain the exact handle and its existing cleanup strategy
in the shared workspace close owner. Both reader and exclusive admission retry
that custody before opening a new owner. Closing immediately expires ordinary
read authority; cleanup remains permitted. Qualify source-before-gate ordering,
one gate attempt per retry pass, callback failure after capture, and body plus
cleanup error retention. An internal capture callback records the handle before
fallible binding and owns cleanup even when it throws. Injected interruptions
before a native close prove this custody contract; they do not prove native
SQLite I/O failure behavior. These controls do not qualify auxiliary-gate
retirement or the pending one-workspace-DB cutover.

The shared close accumulator accepts the exact owner callback, including an
awaited async adapter close. Tag work outcomes explicitly so `throw undefined`
remains a failure; retain original work then cleanup causes, and rethrow a sole
failure by identity. Large caller bodies keep their existing control flow and
ownership transfer; constructor success must leave its returned owner live.
LibSQL smoke owns at most one store at a time. Close it before removing its
temporary root. A failed close retains that root and its diagnostic; preserve
both work and cleanup causes, including thrown `undefined`. Its root observer
captures the exact invocation through a scoped module mock. Run those cases
serially with other users of that module registry until cross-file isolation is
qualified. An ALS observation token alone does not isolate module replacement.
Exercise real configured factory and public TaskSource failure paths separately
from opaque ledger/bridge protocol controls. Capture live admission before
close starts: its read authority deliberately expires on the first close attempt.
Restore injected faults before registered retry, and retain failed fixture roots.

Research repair descriptor controls exercise plan creation, lock creation,
journal append and pending replacement through the public reconcile entry.
Preserve work, real-close and pending-unlink causes in order, including thrown
undefined. An exclusive-open failure grants no pending-file ownership. Successful
rename consumes that ownership; cleanup must preserve a foreign file recreated
at the vacated pathname. Retain interrupted plan/lock/journal and foreign-file
fixtures even when their assertions pass. A phase interruption plus admitted
database-close error must preserve both causes and the held maintenance fence.
Restore the fault and retry through the existing close owner before opening an
observer. Injection after real close qualifies cause retention, not native I/O
failure behavior.

For preloaded named `node:fs` bindings, first prove the interceptor reaches the
actual public call. The qualified Bun control uses an original namespace snapshot
and `await mock.module` for scoped replacement and restoration in finally.
Materialize the snapshot with `{ ...fs }` before the first replacement. A retained
live ESM namespace changes with the mock and cannot restore the original exports.
`mock.restore` does not restore module mocks. A default-export spy alone did not
intercept these named bindings. Keep module replacement out of concurrent bodies
and restore it before any other case or registered cleanup uses the dependency.
See [Bun module mocks](https://bun.com/docs/test/mocks#module-mocks-with-mockmodule).

The public controller durable writer follows the same descriptor accumulator.
Its regressions retain ordered write/fsync, real-close and unlink failures,
including an undefined write cause, and unchanged prior target bytes. Retain both
fault fixtures even when their assertions pass; ordinary success cleans its own
root only after exact published-byte and no-pending-file assertions.

Engine-reader close controls retain the original close, upgrade-inactive and
physical-file identity fence order. Exercise both successful and rejected reads
with drift introduced after admitted open/native source close. Capture the actual
paired gate at `BEGIN DEFERRED`: gate bootstrap verification also closes a handle
for the same filename, so filename-wide counts do not establish paired ordering.
Keep parameterized case names distinct with explicit scenario labels.

Exclusive verifiers and callbacks transfer each raw handle through their source
owner before post-open guards. Its registered retry closes each pending source
once per pass and releases the exact gate only after every source is closed.
A competing native close owner rejects before effects; expired capture still
owns cleanup. Keep original nested body/close errors without duplicate entries.
Reject bound-lease reuse before another open. Fresh acquisition owns unbound
lease cleanup when its pre-open identity check fails; preserve caller-owned leases.
Prime the gate before instrumenting an exclusive owner, so bootstrap handles
cannot qualify its ordering. Match row assertions to the actual safe-integer mode.
Use registered pending-close cleanup after restoring fault spies; never close a
gate independently while source custody is unresolved. Bun documents immediate
statement finalization and connection release with
[close(true)](https://bun.com/docs/runtime/sqlite#close-throwonerror-boolean-false);
injected pre-close interruptions establish custody, not physical SQLite I/O faults.

When a caller sets a parent deadline, every nested command uses its remaining allowance. Setup, sequential children and recovery do not restart that budget. Reject expired or malformed deadline metadata before launching another child. Preserve the original process-tree deadline through clock changes.

Reserve cleanup and report time within the parent budget. A positive reserve gives cleanup at most its allocated half. A zero reserve keeps the existing unpartitioned behavior. No remaining cleanup time means an unattempted UNKNOWN outcome.

Record timeout, status, signal, spawn error and cleanup result separately. A signal or cleanup attempt does not prove that descendants stopped. Require an observed integer terminal status without timeout, signal or spawn error before parsing command output. An expected exit 1 still needs the exact denial and unchanged-state assertions.

The four corrective public CLI cases use the same fixture custody guard. A case starts only after the previous fixture finishes. An UNKNOWN child outcome retains that fixture and fences later cases in the file.

Bun-only subprocess fixtures launch `process.execPath`. For `-e` programs,
embed inert path literals with `JSON.stringify` or use named environment fields;
do not assume Node's positional `process.argv` layout. A missing marker alone
cannot prove descendant termination: arm the real marker timer before emitting
a readiness handshake, assert that handshake, and observe past the timer's
deadline. Keep simulated platform responses separate from real child readiness.
An unconfirmed signal request retains UNKNOWN; absence of a PID or marker does
not turn it into confirmed cleanup.

Keep each case's declared bound. The five repair/recovery seconds, 60-second stopped-source cases and 30-second cleanup/report reserve are operation bounds. They are not new suite deadlines. The stopped-source async teardown uses at most the 15-second cleanup half. Preserve the report half before and after the final binding check.

The initialized paired release handoff case has a 120-second Windows watchdog and a
60-second Linux watchdog. The case covers SDK packing, both artifact stages,
qualification and terminal custody readback. Report elapsed time through the last
assertion and track Windows runs above 60 seconds as performance follow-up. Passing
requires the full custody assertions and observed worker exit. Keep the independent
parent launch and worker observation bounds. Retain timed-out fixtures for
reconciliation and use fresh operations for new tests.

The combined sealed publication, install and manifest drift case has a
60-second Windows watchdog and a 30-second Linux watchdog. Check elapsed time
through the last assertion. Record Windows runs above 30 seconds as performance
follow-up. The case retains the child and individual operation bounds.

Log the owned root before deletion and its actual completion after deletion. A deferred, failed or timed-out cleanup retains custody. It does not authorize another deletion attempt. Do not remove another operation's roots.

Reuse immutable instruction or repair-fixture bytes only while their binding is current. Each mutable workflow has its own project, configuration, Host, journal, artifacts and working directory. Keep process interruption, restart, CAS and report boundaries real. No shared fixture cache may carry authority or mutable consumer state.

The service-custody fixture reuses only a primitive repository ID for exact YAML
bytes in a one-entry cache. Every call copies configuration into a new physical
root and opens real admission and SQLite handles. This identity shortcut does
not validate the configuration loader for each root; loader tests retain that
responsibility. Keep different-root identity and database-isolation controls.
Mutation progress uses Stryker's built-in append-only reporter. Its engine labels
are diagnostic; only complete reports joined with assertion and process receipts
can establish Killed. Partial events or a quiet log cannot establish a score.

Source-only fixtures exclude the exact generated `dist/standalone` directory. Keep required sources, schemas, instructions and current SDK outputs. Do not change the repository text-read limit.
The paused-replacement launcher enters the public export-completeness guard even
when invoked through bin/run.ts. Its SDK dist remains mandatory. Use the shared
selectedTestsRequireSdkArtifacts owner for capture, freshness, restoration and
preparation eligibility; it includes compatibility, paused-replacement and native
Host/handoff fixtures that reach the public launcher transitively. Add a newly
introduced launcher consumer at that single owner and qualify its captured
formation inputs before the selected contour runs. A missing SDK formation receipt is a prerequisite gap, not permission to
omit dist or fabricate exports. Pure selections still avoid SDK preparation.
That launcher's package TESTING.md is also fixture data. Capture it through the
existing bounded fixture-data owner, bind freshness and reject missing bytes;
do not copy it into an already formed image after a failed test.
