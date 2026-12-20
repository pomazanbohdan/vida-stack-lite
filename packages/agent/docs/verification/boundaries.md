# Boundary-specific evidence

[Testing policy](../../TESTING.md) · Required only for the affected scope.

For timestamp contract changes, check every affected published schema leaf
against an independent instant-arithmetic oracle, including numeric offsets,
fractions, leap seconds and Gregorian century boundaries. The internal developer
command `bun tooling/rfc3339-schema-patterns.ts` updates the legacy leap-second
alternations without reformatting schemas and refreshes the runtime config schema
pin when that schema changes. It runs no tests and grants no numerical evidence.
Keep regex fragments in raw literals; verify regeneration and idempotence in the
existing completeness tests before publishing changed schema bytes.

Compare the maintained source AST inventory with fresh function, line, statement
and branch coverage. Require exact 100% coverage for the selected new/modified
production-file scope, with no missing function mappings. Executing a function
alone does not establish meaningful assertions or complete scenario coverage.
The shared AST inventory in `tooling/function-inventory.ts` supplies the
function identities and complexity values used by the CRAP gate and Git quality
hook. Do not add another inventory. Every retained CRAP budget row binds its
published `identity` to one reviewed `current_identity`; these pairs must be
one-to-one and exhaustive. Unpaired current functions require new-function
budgets, and unpaired published functions require removal dispositions. Do not
infer correspondence from matching ordinals or body hashes.

Function evidence retains the exact Istanbul key and body coordinates from that
same geometry join for navigation. It adds no AST, inventory, scan or hash pass.
These optional diagnostic fields do not change IDs, counters, correspondence,
budgets or admission. Historical reports without them remain unchanged; missing
coordinates are a navigation GAP, not permission to guess from names or order.
Before using a retained location, match its key and geometry to that report's
bound Source map. Never combine locations and counters from different inputs.
For branch repair planning, reuse that same report's native arm counters and
bound branch map. Require the listed zero-count arms to equal the summary
deficit. An implicit-if arm may have empty endpoints; label its containing-if
range explicitly instead of inventing an else location. Unavailable branch
diagnostics are unknown, not zero. These lists guide cases and confer no
numeric admission. Passing negative cases need not increase Istanbul coverage
when its existing operand counters were already reached.

Give each inventoried callback or projection its own disposition. A parent row
does not account for its nested callable. When a new callable extracts original
inline logic that had no callable identity, review it under the existing
new-function policy. When an original callable moves into a helper, preserve
that original identity and ceiling on its actual successor. Added callers or a
new name do not make that retained role new.

Scoped report v3 uses explicit reviewed Source pairs when an implementation
splits across files or several files merge. The original/current function
dispositions remain exhaustive and one-to-one, with every original ceiling
unchanged. V1/v2 retain their existing interpretation. A reused original name
for a new thin adapter requires an explicit published `identity_reuses` record
binding the original role to its different substantive successor, plus a
separate new-function budget for the adapter. The producer and projection
consumer both reject missing, duplicate, foreign or unused reuse records.
Removed-plus-new identity resets remain forbidden. V3 requires
`source_mapping_kind: reviewed-pairs` and an explicit `identity_reuses` array,
including an empty array when no name is reused.
V3 also requires explicit `new_source_paths` and `removed_source_paths` arrays
in the published review and report. Together with the reviewed pairs they must
partition the exact current/original Source inventories without overlaps;
an omitted edge cannot silently classify a Source as added or removed.

Keep recorded contour Source selections immutable. A changed active Source
group gets a new contour name; preserve its predecessor under the existing
retired registry rather than invalidating historical receipts. The current
`main-governance-validation` owns both Edictum and the extracted approval-record
parser. Historical `main-governance` keeps its original single-Source selection.
All affected test selections stay intact; reassignment does not establish a
new closure, improve a score or change global Source coverage requirements.

For retained snapshots whose reports reused a contour name before this rule,
the snapshot reader resolves the archived selection by the original name and
captured `tooling/mutation-partitions.ts` digest. Require the archived Source
inventory and every claimed complete test selection to match that declaration.
The JSON keeps the original name, statuses and inputs. The Markdown shows the
archived selection under its retired heading. Active declarations govern new
reports for reused names, campaign selection and active closure counts.

Historical static inventory artifacts can contain both `baseline` and `current`
arrays. Only the original `baseline` array, corroborated by the published
measurement and original Source, establishes a frozen retained ceiling. A row
present only in `current` cannot establish a published counterpart or budget.
Review absent-original roles under the unchanged new-function policy; do not
introduce extra closures to satisfy a ceiling inferred from candidate data.

Published CRAP evidence uses the standard Bun coverage report with its run
manifest, immutable input snapshot, and process receipts. The evidence must bind
the published Source, selected tests, pinned runtime, and exact coverage-tool
bytes. A synthetic function table or source fingerprint alone is not coverage
evidence.

Mutation qualification targets 100% confirmed Killed mutants in the selected
scope and runs only with explicit manual authorization. Survived, NoCoverage,
timeout, execution/compilation errors, missing partitions and uncertain outcomes
cannot establish a passing result. A suspected equivalent mutant needs explicit
reviewed disposition and remains a GAP under the current executable gate.
Ordinary task authorization does not automatically launch mutation. Pending
manual mutation proof is reported as pending, never as achieved qualification.

For an explicitly authorized core-first campaign, improve one existing partition
at a time. Establish a passing original dry run, then classify every generated
mutant through the existing assertion/custody evidence owner. A survivor needs
a contract-backed regression or a product correction; never change correct
behavior merely to raise the score. Missing coverage needs a real scenario.
Runner errors, timeouts and incomplete receipts block the affected scope and
stay outside confirmed Killed. Generated scenarios remain unreviewed until
reviewed, and N/A needs a contract reason.

Reuse the captured input closure, function inventory and scenario/test IDs.
Invalidate evidence only for changed source/tests/tooling/config and their
affected callers. Independent agents may analyze disjoint mutants or prepare
disjoint fixes; one lead owns shared files, measurements and final admission.
Do not run duplicate full suites, scans or hash passes per agent. A complete
selected partition at100% is local proof, not global coverage/CRAP/mutation
acceptance. Preserve exact coverage and frozen complexity/CRAP requirements.
Retained .tmp and coverage report/snapshot trees are evidence, not fresh Stryker
sandbox inputs; keep them excluded from sandbox copying without deleting them.

The former combined `main-contracts` campaign is retired after two complete
attempts reached its unchanged deadline. Its original reports remain historical
observations. The active `main-public-ingress` and `main-envelopes` declarations
preserve its exact two-Source and four-test union, including shared fuzz tests.
Run and qualify each complete child separately. Neither child alone closes the
former obligation, and their results never synthesize a parent score. The
registry defaults to active declarations; only historical projection opts into
retired metadata. Preserve each old status, acceptance flag and counter while
excluding retired contours from active denominators and closure counts.

For public authorization and governed-write validators, assert value equality,
an independently owned frozen result, and isolation from later caller changes.
Do not require the input object by reference. Use a valid captured Proxy control
and an invalid captured image whose live reads would pass; require zero live
gets during validation. Rebase operation hashes before a scope-denial control
so an unrelated binding rejection does not mask the intended boundary. The
builder must consume the returned intent. Native matcher argument errors are
runtime failures, not assertion-confirmed kills. Neither a generic JUnit Error
nor a positive testcase assertion count establishes the throwing matcher's cause.
For exact rejection identity, await the existing `rejectionReason` helper before
asserting the returned error and disposing of fixtures. A Bun matcher typed as
returning void is not an awaitable completion boundary. Format changed TypeScript
files with pinned `bun fmt --no-script` before staging, then run the unchanged normal
hook. Keep full captured static checks there; do not repeat full suites to fix a
formatting or matcher-typing failure.

The main-host contour selects `tests/host-capability-boundary.test.ts`. Its two
native cases own the seven host assertions extracted from the combined Cedar
completeness case. Provider cases run in the parent Bun process with fresh
query imports, so assertions and instrumentation use the same process. Snapshot
complete module exports before replacement and await restoration of both
namespaces after every provider case, retaining every cleanup error. Do not use
mock.restore() to reset module overrides. Keep these mocks serial and exclusive
until parallel qualification; modified tests invalidate old shard reviews.
NTFS/ReFS descriptor simulations are not native Windows qualification.
Observe a successful target call with not.toThrow and separately assert its
exact result. Keep imports, mocks, hooks and runner health outside that assertion:
their failure cannot become a product assertion kill. Test Windows provider
attestation and supported-filesystem proof independently, including false/true
and true/false combinations; a positive pair alone cannot distinguish AND/OR.
The full test selection retains all fourteen former completeness cases in their
owner test files. Avoid eager configured-context/index setup in this narrow contour: a
mutant's import/setup error cannot substitute for the target assertion.

The main-runtime-timing contour owns only src/runtime-timing.ts and selects its
direct runtime-timing-boundary test plus the single runtime-kernel-composition
case shared with the kernel contour. Kernel keeps its existing core tests, including
configured-workflow and smoke. The emitted-SDK regression belongs to
sdk-package-compatibility and remains in the full selection with SDK freshness.
Never compare Stryker-instrumented Source with an unmutated formation receipt
or rebuild dist per mutant. The full
selection retains the timing public-output subprocess check separately. Do not
substitute its child-health result for attributable target assertions.

For an asynchronous target expected to succeed, the timing test's local
expectTimingResult asserts doesNotReject around that target invocation and then
returns its result for separate exact payload assertions. Keep fixture setup,
imports, hooks and cleanup outside the assertion boundary. The real adapter
binds the node:assert AssertionError to its body; no Node process is needed.
Assert returned objects and call-ID types before property access or regex
matchers, so a missing target value fails the intended assertion. A raw runtime
exception or a matcher argument error remains unproven. Do not pad assertion
counts or relax the classifier to admit it.

`expectReturned` uses `node:assert/strict.doesNotThrow`. The real-adapter
synchronous-helper control copies the maintained `expect-rejection.ts` byte-for-byte.
It qualifies preserved ordinary/undefined returns and an attributable AssertionError
for thrown undefined with zero JUnit assertions. Invalid assertion arguments and
unrelated runtime errors remain rejected by the strict JUnit reader. This is
mechanism qualification, not a mutant score. Retain separate result assertions;
the helper checks completion of the target invocation only, not fixture health.
Its four serial adapter children justify the enclosing test's explicit 15 s limit;
the default remains 5 s per test.

Envelope descriptor regressions must check invalid captured schema/kind and stale
captured revisions against benign Proxy reads. Require zero live reads, independent
returned identity, null-prototype records and payload alias isolation. Assert the
actual consumed result. Envelope images remain mutable; public ingress validators'
deep-freeze contract does not extend to envelope validation.

The maintained fuzz command selects scenarios by source owner. It runs
`fuzz-public-ingress.test.ts`, `fuzz-config.test.ts`, `fuzz-envelopes.test.ts`,
`fuzz-authorization.test.ts` and `fuzz-install-toolchain.test.ts`.
The installer properties reject five families of malformed manifests before
any dependency or initialization process starts. Each property uses the
configured run count.

The partition registry owns the maintained fuzz selection. Capture one
contour's evidence with
`bun bin/bun.ts run test:fuzz:pinned --evidence=bun-cli-installer`.
The focused Bun runner retains the run manifest and test cases with JUnit and
AST bindings. The property helper records actual trials, skips, shrinks and
seeds from fast-check. A replay or incomplete run stays outside passing fuzz
evidence. The receipt points to the captured bytes and preserves a known
failure or uncertain outcome.

Import the printed fuzz receipt with `quality:contours --report`. Its saved
case and property results appear in `quality:contours --file` alongside the
selected coverage run. The view compares the Source digests and shared input
closure, so changed inputs remain visible with their original outcome.
Fuzz outcomes carry their own metric and leave coverage, CRAP and mutation
qualification with their existing owners.

Their shared helper owns seed/run/replay settings and unknown-value generation;
it registers no tests and loads no configuration. Pure ingress fixtures carry
synthetic identity fields only. Configured authorization keeps genuinely issued
config/context capabilities. Preserve the named-field malformed request checks
in ingress and the corresponding authorization denials in Cedar. Keep all seven
unknown-value validators: the three owner groups each retain the configured run
count, increasing this property's default total from 1,000 to 3,000 trials. Named-field
validation remains a separate 1,000-trial check; Cedar retains its 1,000 denial trials.
Do not import an aggregate test module during full discovery. The retired
main-contracts selector retains its historical fuzz.test.ts path for receipt
interpretation only; it must never launch an archived suite. Changed selections
require new receipts and do not rewrite old observations or replay paths.

Ingress residual controls isolate lexical timestamp rejection from native parsing,
and inject one parsed-null value among valid evidence values. Keep exact native
error assertions and restore parser spies before normal-call controls. Verify
object/non-null results before property access so an empty return is an attributable
assertion failure. The separate error-fallback file wraps a real schema validator:
only after false with nonempty real diagnostics does it expose a nonmutating
malformed diagnostic view. This tests defensive formatter fallbacks, not valid
Ajv ErrorObject data. Restore the compile spy before public calls, then verify
normal vendor diagnostics. No fake validator success or capability is permitted.

Timing invalid-input cases must observe absence of side effects, not only the
fallback error code. Give non-string message/code values a counted slice getter,
and invalid clock/threshold values a counted coercion hook. Require zero reads
and coercions, preserved original failure/result, and no action on an invalid
threshold. The same validated primitive must reach the numeric/string operation.

Mutation budgets have one data-only owner in
[mutation-limits.ts](../../tooling/mutation-limits.ts). They do not replace the Bun
per-test default or the full coverage deadline. A test command has a180000ms
hard cap; Stryker's dry-run envelope is240000ms to leave termination/evidence
headroom. Stryker derives a mutant allowance from twice its measured original
baseline plus10000ms, bounded in practice by the command cap. A partition has
a900000ms deadline. These are independent layers, not900000ms per test.
Command receipts record their configured cap. The existing process observer
owns termination escalation and output completion. If an outer Stryker deadline
interrupts a command before a complete receipt, the result remains timeout or
UNKNOWN; never infer an assertion-confirmed kill. Split oversized scopes rather
than raising all budgets. Changed limit/tool inputs require fresh affected proof.

The native batch pilot applies that same factor/overhead policy to one measured
complete passing baseline, retaining its existing190000ms command-plus-overhead
ceiling. Its diagnostic summary records the elapsed baseline and derived
allowance. Before each producer starts, the shared remainder must cover that
whole allowance; otherwise the remaining IDs stay budget-spent and unattempted.
This never resets the partition deadline or reclassifies an already-started
UNKNOWN. Actual hangs, incomplete captures and failed custody retain their
existing outcome. Per-test and coverage deadlines stay with their current owners.

Keep assertion diagnostics bounded for large payloads. A missing-throw Bun
`toThrow` assertion can serialize a multi-megabyte return into stderr and JUnit,
exceeding receipt bounds. Use native `assert.throws` with the expected error
message; assert the type before a large successful-value comparison, then compare
with a boolean assertion instead of printing both payloads. Qualify the missing-
throw negative control separately and retain its expected failure. Do not raise
capture limits or admit truncated artifacts. Path assertions whose custom Bun
labels produce generic JUnit Error need native assertions, preserving the exact
corpus, seeds and malformed UTF-16 values; positive body events alone do not waive
the AssertionError and custody requirements.

Budget fixtures retain exact thresholds while limiting per-array work. Prefer
many short unique string lists over a few enormous lists when testing an aggregate
resource cap; account independently for every included list and record. Exact-
limit invalid fixtures may deliberately reach a named later guard, while over-
limit fixtures must reach the aggregate guard first. They do not prove that the
whole invalid ledger is accepted. Check schema conditionals and uniqueItems before
claiming a semantic witness; earlier schema rejection cannot kill that later guard.

Stryker partitions reuse one scratch root. Record each process receipt and
post-run input check before deciding whether another partition may start.
UNKNOWN, incomplete output, signal, spawn error or missing owned-group termination
proof stops that sequence. A direct exit, including exit0, is not group proof.
The output-capture500ms close envelope includes stream reads, queued writes,
file sync and file close; its expiry does not identify the stalled phase.
Await both capture outcomes without an unhandled rejection. Even after a read,
write or sync failure, attempt reader release and native file close. Cancel a
failed reader before releasing its lock so an emitting child cannot block on an
unread pipe until the command deadline. Preserve cancellation errors too. A settled
capture failure retains the observed child exit/custody and ordered per-stream
error codes as `output-capture-failed` with `complete:false`. A deadline remains
`output-capture-incomplete`; neither state can qualify a mutation kill. A held-
sync regression releases its gate and observes both closes before fixture cleanup.
On supported POSIX hosts, a normal owned-group exit first probes group absence
without waiting or issuing another signal. If descendants remain, reuse the
existing bounded TERM/KILL settlement before returning. Preserve the original
leader exit/signal and timedOut:false plus the non-successful unobserved-group
diagnostic; successful cleanup updates custody, not execution success. Unsupported
group observation remains GAP.
The POSIX group observer is qualified on Linux. The Windows x64 owned-executable
route uses a native Job Object created with atomic JOB_LIST assignment before the
suspended process resumes. It restricts inherited handles to stdio, preserves
argv/environment bytes, binds the retained process handle and FILETIMEs, and
observes Job accounting ActiveProcesses0 before claiming group closure. Timeout
cleanup uses the owned Job; a direct-child exit or missing PID is insufficient.
Its platform qualification is the maintained native Windows process test. A
passing local qualification does not qualify a full mutation campaign. Windows
native FD3 is unsupported and rejects before launch; other missing platform
evidence remains GAP. Preserve every earlier UNKNOWN and its resource namespace.
Known nonzero exits stay available for reporting; they permit another partition
only with affirmative group termination. Importing the mutation gate runs no
campaign or inventory. These controls do not establish Killed mutants.

Rewritten test and shared-helper assertion adapters share one async context per
child while retaining exact file and test-body identities. A consumed assertion,
runtime error or overlapping body's assertion is not proof for another body's
failure. Exclusive adapter publication permits only exact equal-byte retries;
the child classifier's own fixtures do not qualify a full mutation scope.

For a demonstrated test bottleneck, record comparable whole-command timing,
collection/setup and child outcomes, then research relevant current official
documentation. Optimize the actual cause while retaining test selection,
isolation, assertions, security and evidence. Do not increase a timeout merely
to improve the reported result. Keep the focused-batch/one-completion-run policy
below; no separate benchmark or ROI lane is required.

Record the actual filesystem and mount backing each fixture. A private bind
mount inherits its backing filesystem; a path named `/tmp` does not prove tmpfs.
For an explicit retained scratch parent, reject a path inside Source, the execution
image, dependency root or runtime root before allocating scratch. Check canonical
paths and exact directory identity. This does not prove separation from nested bind
mounts, path replacement races or descendant effects; those need separate custody
evidence before admitting a successor.
For disposable functional/process-recovery cases, an explicit owned host tmpfs
root can preserve real filesystem calls and every fsync without disk flush
latency. Retain failed or UNKNOWN roots after the child namespace exits; do not
use an ephemeral namespace-only tmpfs that loses them on exit. This does not
qualify power-loss durability or activate parallel coverage. Recheck the same
selected cases without filesystem timing spies before attributing an improvement.

For a selected retained host tmpfs, keep Source, execution images, SDK inputs,
stage records, raw logs and numeric reports on durable storage. After observing
terminal producers and group closure, preserve the entire new owned scratch in
a durable archive and verify its files, modes and link targets against the
unchanged original. Retain both original and verified archive, including every
failed or expected-UNKNOWN DB/sidecar; record Source/run identity, archive digest,
paths, capacity and verification result in WORK. Do not place the only retained
evidence on a filesystem lost on host reboot. This retention copy does not
reattest an earlier run or authorize replay. Keep the same admission floors and
memory/worker caps; a faster functional run does not prove power-loss durability.

Parallel writers use disjoint files. The lead schedules runtime measurements
sequentially and holds edits to observed package inputs during each run. Save
the command, terminal exit, raw log and exec session ID before yielding. Compare
identical cases and instrumentation under the same resource conditions. Keep
operation-count reductions separate from elapsed-time improvement. Partial
reporter rows, including nested child output, cannot establish whole-suite
min/mean/p95/max; setup and collection need their separate elapsed evidence.


## Required agent regressions

See the [scenario contracts](../../docs/research/test-regression-contracts.md#required-agent-regressions) for the maintained cases in this section.

### Public CLI and diagnostics

See the [scenario contracts](../../docs/research/test-regression-contracts.md#public-cli-and-diagnostics) for the maintained cases in this section.

Terminal research output uses a fresh supported research_light fixture with
actual public reports and the issued synthesis catalog. Match the completed
normalization plan, action/issue and artifact bytes, refuse tampering without
database changes, restore exact bytes and check same-version retry. Engine
success must join the same terminal journal and ordered complete observations;
non-success, foreign runs, pending requests and mismatched observations stay
blocked. Keep the generic ledger status and delivery gates unchanged.
Terminal delivery uses a configured terminal deliver stage and the same exact
engine/journal proof. Reuse its completed native bridge fixture before final
assurance creation; assert unchanged Host/Journal, current instruction binding,
changed Source refusal, exact restoration and same-version retrieval. Existing
implementation, validators, tester and issued proposal checks remain required.

### Configuration and configured context

See the [scenario contracts](../../docs/research/test-regression-contracts.md#configuration-and-configured-context) for the maintained cases in this section.

### Admission, ownership and reporting

See the [scenario contracts](../../docs/research/test-regression-contracts.md#admission-ownership-and-reporting) for the maintained cases in this section.

### Recovery, repair and migration

See the [scenario contracts](../../docs/research/test-regression-contracts.md#recovery-repair-and-migration) for the maintained cases in this section.

### Failed prewriter recovery

See the [scenario contracts](../../docs/research/test-regression-contracts.md#failed-prewriter-recovery) for the maintained cases in this section.

### Filesystem and resources

See the [scenario contracts](../../docs/research/test-regression-contracts.md#filesystem-and-resources) for the maintained cases in this section.

## Formation and installed evidence

See the [scenario contracts](../../docs/research/test-regression-contracts.md#formation-and-installed-evidence) for the maintained cases in this section.

## Development-controller qualification

See the [scenario contracts](../../docs/research/test-regression-contracts.md#development-controller-qualification) for the maintained cases in this section.

### Controller child observations

See the [scenario contracts](../../docs/research/test-regression-contracts.md#controller-child-observations) for the maintained cases in this section.

## Integration, assurance and acceptance

See the [scenario contracts](../../docs/research/test-regression-contracts.md#integration-assurance-and-acceptance) for the maintained cases in this section.

### Lock pathname replacement and informational CLI isolation

See the [scenario contracts](../../docs/research/test-regression-contracts.md#lock-pathname-replacement-and-informational-cli-isolation) for the maintained cases in this section.

### Bounded read allocation and canonical Git marker

See the [scenario contracts](../../docs/research/test-regression-contracts.md#bounded-read-allocation-and-canonical-git-marker) for the maintained cases in this section.

### Fresh UNKNOWN storage refusal and move afterimages

See the [scenario contracts](../../docs/research/test-regression-contracts.md#fresh-unknown-storage-refusal-and-move-afterimages) for the maintained cases in this section.

### Finite native dependency admission

See the [scenario contracts](../../docs/research/test-regression-contracts.md#finite-native-dependency-admission) for the maintained cases in this section.

### Fresh CLI timing custody

See the [scenario contracts](../../docs/research/test-regression-contracts.md#fresh-cli-timing-custody) for the maintained cases in this section.

### Owned read filesystem timing custody

See the [scenario contracts](../../docs/research/test-regression-contracts.md#owned-read-filesystem-timing-custody) for the maintained cases in this section.

### Acquired read namespace custody

See the [scenario contracts](../../docs/research/test-regression-contracts.md#acquired-read-namespace-custody) for the maintained cases in this section.

### Release consent and no-effect recovery custody

See the [scenario contracts](../../docs/research/test-regression-contracts.md#release-consent-and-no-effect-recovery-custody) for the maintained cases in this section.

### Conflicting UNKNOWN publication afterimages

See the [scenario contracts](../../docs/research/test-regression-contracts.md#conflicting-unknown-publication-afterimages) for the maintained cases in this section.

### Initial atomic intent publication custody

See the [scenario contracts](../../docs/research/test-regression-contracts.md#initial-atomic-intent-publication-custody) for the maintained cases in this section.

### Typed no-effect retirement and unchanged completion bounds

See the [scenario contracts](../../docs/research/test-regression-contracts.md#typed-no-effect-retirement-and-unchanged-completion-bounds) for the maintained cases in this section.

### Reviewed non-applicability for the FS attestation data file

`src/config/fs-safe-attestation.ts` has a file-specific independent review at
`/workspace/attachments/fs-safe-attestation-na-applicability-review-v295.md`.
The reviewed partial plan records only that file, the exact current source digest,
the `b549951` path absence, zero current callable roles, and that executable
attestation remains owned by `safe-repository-access.ts`. Its disposition is
bound to immutable review `93628e28772dbffcbb503fbb27e5a4977a86f814`; it authorizes
only the separate applicability lane and requires qualified producer/reader controls.
The older broad
`scope_review_20261013_small` entry is not this authority.

The receipt uses `VidaScopedCrapApplicabilityNA/v1`, a separate lane
from every numeric `VidaScopedCrapBudgetReport/v1` through `/v3`. It carries
`status: reviewed-not-applicable`, null CC and CRAP fields, the exact contour,
review commit/key and budget digest, `baseline_ref: b549951`, explicit path
absence, `current_callable_count: 0`, `original_callable_count: 0`, the exact
selected Source digest and coverage run/report/manifest digests, and the complete
test, tool, module and test-selection bindings. It cannot be represented as numeric
`0/0` and cannot satisfy `maximum` or the ordinary frozen-CRAP triple.

The producer reuses the already validated current coverage inputs and canonical
function/branch maps from that same Source AST; it adds no parse, Source walk or
Source hash pass. Its counter-only validator checks the complete existing provenance,
maps and raw counters but explicitly grants no numeric coverage admission. The
ordinary focused validator still requires a positive exact function denominator.
The separate applicability owner alone requires positive exact lines/statements
and zero functions/branches. Reject if the current Source binding is missing/stale, any callable is
present, the pinned historical inventory contains the selected path, any callable
responsibility is removed or delegated, or inventory lookup is incomplete. The
N/A receipt reader admits only this exact contour and review key. It requires matching
complete line and statement coverage with positive denominators, zero functions and
zero branch denominator for this reviewed data-only file. A separate closure join
requires a reader-validated full all-Killed native report with identical
source/test/tool/module closure and selected tests; the N/A producer never reads or
re-admits native artifacts. A distinct projection may display “reviewed N/A” only for those compatible
observations; the ordinary numeric schemas, ceilings, maxima, and all other contour
selection rules remain unchanged.

Focused negative controls must reject a foreign contour/review key, missing or stale
Source binding, a current or original callable, a present baseline path, incomplete
inventory, non-null numeric metrics, 0/0 or incomplete line/statement evidence,
nonzero branch denominator, mismatched coverage/report/manifest/test/tool/module/
selection bindings, partial or non-all-K native proof, and any attempt to treat N/A
as a numeric frozen report or completed ordinary triple.

Use the explicit `contour-stage.ts --lane crap-applicability` with the FS contour,
the fresh absolute `--coverage-run`, the immutable review commit as `--budget-ref`
and the canonical external `--output`. The stage forwards `--applicability-na` to
the existing CRAP owner; ordinary numeric frozen stages reject N/A receipts.
The progress owner captures the coverage report digest during its existing bounded
read, only for coverage imports. The separate join matches both that digest and
the manifest digest, selected tests and Source/test/tool/module closure against
the applicability receipt and the existing reader-validated full native proof.
Missing legacy report-digest metadata keeps this separate join open; it does not
invalidate or numerically promote any historical triple. Conflicting retained
digests are rejected; a newly captured digest may only enrich an otherwise
identical observation. Do not launch an older strict projection controller after
the new applicability observations have been published.

## LocalWorkItem native integration cases

These named exceptions authorize the current LocalWorkItem test implementation. Execution and full acceptance remain pending. They apply only to `tests/local-work-item-store.test.ts` and `tests/local-work-item-recovery.test.ts`. Use the same explicit `timeout_ms` in the fixture case and Bun test. The5000ms default, unrelated tests, production budgets and frozen numeric walls stay unchanged.

A fresh native create completed in5247.0734ms (case5260.6117ms) after the raw-journal CAS correction. Multi-operation cases have finite counts in the task plan. The original5s failures remain retained; these behavior ceilings do not establish5s performance.

| Exact case name                                                                     | Timeout |
| ----------------------------------------------------------------------------------- | ------- |
| native creates strict records with provider refs in independent products            | 15000ms |
| native shares numbering and preserves reclassification aliases                      | 45000ms |
| native applies arbitrary and equal-type hierarchy without fixed leaves              | 60000ms |
| native rejects invalid topology and stale revision without effects                  | 45000ms |
| native refuses unsafe and no-follow store paths                                     | 15000ms |
| native serializes concurrent allocation without number reuse                        | 30000ms |
| native preserves disabled records and explicit root storage                         | 30000ms |
| native rejects exhaustion and alias collision without effects                       | 45000ms |
| native recovers create interrupted before counter reservation                       | 30000ms |
| native recovers create interrupted after counter reservation                        | 30000ms |
| native recovers create interrupted after record publication                         | 30000ms |
| native recovers create interrupted after derived index publication                  | 30000ms |
| native keeps WorkItem publication pending when the record changes during index repair | 30000ms |
| native verifies the derived index before and after completing a WorkItem journal     | 30000ms |
| native preserves the index when a completed peer record is missing during retry      | 45000ms |
| native retains a pending journal when a completed peer disappears before index publication | 45000ms |
| native refuses two creation journals that claim the same WorkItem                    | 45000ms |
| native refuses policy and owner drift during recovery                               | 30000ms |
| native retries completed operations after later mutations without reverting history | 45000ms |
| native fences WorkItem drift during history index repair                            | 45000ms |
| native fences a relocated WorkItem journal before writes                            | 45000ms |
| native refuses inconsistent WorkItem journal status and phase                       | 30000ms |
| native refuses to republish a completed WorkItem mutation                           | 30000ms |
| native refuses a rehashed mutation that changes unrelated record fields             | 30000ms |
| native fences WorkItem drift during mutation planning                               | 30000ms |
| native refuses stale configuration before WorkItem reservation and replay           | 30000ms |
| native refuses to reserve a rewound counter for completed creates                   | 30000ms |
| native refuses a changed reserved WorkItem postimage before writing                 | 30000ms |
| native resumes first create after owner and counter initialization interruptions    | 30000ms |
| native refuses store initialization without exact custody                           | 30000ms |
| native verifies the newly persisted journal before reserving another number          | 30000ms |
| native refuses counter byte drift after persisting a new journal                    | 30000ms |
| native transitions reordered and whitespace journal preimages                       | 15000ms |
| native refuses journal byte drift at CAS without overwrite                          | 15000ms |
| native fences pending and ambiguous publication without replay                      | 30000ms |
| native retains post-effect lock-release uncertainty                                 | 30000ms |
| native retry digest ignores live capabilities and unrelated mappings                | 30000ms |
| native invalid requests leave an absent store uninitialized                         | 15000ms |
| native exact retry is idempotent and changed payload conflicts                      | 15000ms |
| native diagnoses unowned legacy data without adoption                               | 15000ms |

Keep pure key and the six fixture-custody controls at5000ms. Replace the old uncommitted one-record diagnostic test with the strict-record case while preserving phase/target/key/UUID assertions. Replace the old lost-publication-ack test with the after-record-publication case, preserving same UUID/number, ready/no-pending and exact-retry assertions. Historical reports retain their old names/results.

The rewound-counter regression creates two records, changes the counter once
and verifies both refusals preserve their journals and the counter. The
postimage regression interrupts counter reservation and changes reserved
record bytes with the original digest. It verifies the refusal preserves the
journal, counter and index and leaves the record absent.
It also recomputes the digest and verifies that initialization still refuses
the changed record. The mutation control recomputes the postimage digest
after changing a field outside the recorded reclassification request. Resume
preserves the existing record, counter, index and pending journal.

The after-record-publication control changes the caller's enabled types and
access after the original native lock is acquired. Recovery must finish
under that lock using the original validated binding and preserve the
published record identity on exact retry.

The pending index-repair control uses 1/2/1/2 M/R/W/F maxima. After real
record publication and a lost acknowledgment, resume creates the index and
observes a same-size record edit at that boundary. The edited record, exact
pending journal and allocated counter are preserved. Restoring the record
allows exact resume to finalize the same operation.

The derived-index control changes the published index before journal completion.
The operation returns reconciliation and retains its pending journal and edited
index. A second edit after journal completion also returns reconciliation, with
the applied journal retained. Exact resume repairs the index without allocating
a new number, and an unchanged retry reads the index once.

The peer-record controls move an existing record out of the store during
completed retry and after a fresh record write. They preserve the index and
completed journals, and the fresh operation keeps its journal pending.
Restoring the peer lets exact resume recover the original allocation and index.
A fresh operation reads the earlier creation journal once. An unchanged
completed retry skips the earlier journal.

The duplicate-creation control assigns a second journal to an existing UUID
in a retained fixture. Inspection, a fresh create, index repair and a reserved
retry require reconciliation. Quarantining the conflicting journal lets exact
resume restore the index without advancing the allocation.

The history index control reclassifies one WorkItem and changes the record
during journal verification and again after an actual index repair. A
drifted record requires reconciliation in both cases. Drift observed before
repair preserves the index preimage, and both observations preserve the
edited record and committed journal.

The relocated-journal control creates and reclassifies one WorkItem, then
moves that operation's journal to a different filename inside the fixture.
History retry, inspection and a fresh create fence the store. The phase
control stops before publishing the first record, then records a pending
operation with a published phase. Resume preserves the reservation and
the recorded bytes for reconciliation.
A completed-mutation control restores the record's prior bytes after a
successful reclassification. Resume preserves the record, journal and index
for reconciliation.
The mutation-planning control edits the target after the inventory read.
Reclassification preserves the edit, index and counter and leaves the
operation journal absent. A fresh retry uses the edited record.

The first-create recovery case interrupts the owner write and then the
counter write in the same journal. Recovery must preserve the UUID, allocate
number 1 once and leave a ready store after exact retry. The custody control
checks both a conflicting index and a pending journal without initialization
proof. Both refusals preserve the disk preimage.

In an initialized store, one control changes the newly persisted journal
before counter reservation. It checks that the damaged journal is retained
and the counter, existing record and index stay intact. A second control
changes the counter's bytes at the same boundary and checks that the
reservation remains pending. It then resumes with a conflicting target record
and verifies that the counter, index, journal and record retain their bytes.

Retain all new Task2 fixture roots, including passing negative controls. Check finite monotonic completion after the body and after awaited owned cleanup. Timeout or a termination request is not quiescence. Real native positives/recovery and one-shot real-IO fault wrappers remain required; do not substitute mocks or remove assertions. Stop on new failure or timeout, preserve evidence and fix its cause instead of increasing the ceiling.

A case split retains its aggregate mutation/read/preparation/fault allowances and may not increase the sum of its ceilings. Ordinary behavior runs record whole-command and per-case timing under a finite selected-case-sum plus30000ms outer reserve. This is not coverage admission: the named ceiling sum exceeds300000ms, so the frozen coverage producer stays unadmitted until measured stable selection fits or an independently reviewed existing-owner partition/counter-union plan exists. Do not increase the numeric wall or claim100% from focused behavior.

The public WorkItem test in `tests/work-item-cli.test.ts` uses a fresh project
created by `vida-agent init`. Its 120 s case includes initialization and all
command invocations. Each process has a 25 s bound. Check the selected store,
stable record identity, stale revision refusal, exact resume, product isolation
and the pending clean-init fence through the public CLI.

The exact serial `work-item-cli` diagnostic selects that test file and
`bin/vida-agent.ts` plus `bin/work-item.ts`. The snapshot walks the public
entrypoint's declared import closure. The CLI observer records the fourteen
operation children in order. Fixture initialization and the help check use
ordinary dispatch. Each observed operation binds the run-owned temporary
fixture, canonical argv, expected result, and configuration and request
fingerprints at the launch and child-startup boundaries. The pending clean-init
case also binds its marker. Validation rebuilds both Source maps from the same
terminal and child receipts used by the producer. The diagnostic leaves frozen
CRAP and mutation qualification pending.

The serial `work-item-source` diagnostic includes that CLI test and the five
store, recovery, hardening, fixture custody and catalog test files. It measures
the two CLI sources together with `src/work-items/catalog.ts`,
`src/work-items/key.ts` and `src/work-items/store.ts`. The same fourteen native
children attest counters for all five sources. The runner merges those counters
with the Bun Test process counters in one report under the existing 300 s budget.
The exact source and test allowlist lives in the CLI coverage collector.

The declared `bun-work-items` contour uses those six test files and measures
`bin/work-item.ts` and the three WorkItem library files. The same fourteen
children enter through the snapshot's `bin/vida-agent.ts`. The collector
requires matching module and tool digests for that launcher and reports
counters for the four registered Sources.

### LocalWorkItem hardening controls

Root's full-review Minor disposition adds the following finite controls in `tests/local-work-item-hardening.test.ts`. Existing22case allowances, the5000ms default and the300000ms numeric wall remain unchanged. These are ordinary behavior ceilings, not numeric admission.

| Exact case                                             | M/R/W/F maxima | Fixture/test ceiling |
| ------------------------------------------------------ | -------------- | -------------------- |
| native inspection fences invalid owned counters        | 2/3/3/0        | 30000ms              |
| native inspection fences a missing items directory     | 1/1/2/0        | 15000ms              |
| native index titles stay literal on one line           | 1/1/1/0        | 15000ms              |
| native reparents an existing child to root             | 3/1/0/0        | 30000ms              |
| native preserves foreign entries in an owned store     | 2/1/1/0        | 15000ms              |
| native preserves a foreign root index without adoption | 1/1/1/0        | 15000ms              |

The schema/catalog consistency case remains at5000ms. Each new fixture has at most2records, at most16explicit authoritative paths per snapshot and at most4observation groups. The missing-directory control moves only its NEW owned items tree to a retained sibling after resolved containment checks; it removes nothing. Foreign/counter/index preparation is explicit controlled input, not natural history. All roots remain retained. New native ceiling sum120000ms plus pure5000ms; a whole30case ordinary selection is775000ms plus30000ms reserve, and still does not admit a numeric selection.

The `native fences an owned store after the last operation journal disappears`
control uses a 15000ms fixture/test ceiling and 2/1/1/0 M/R/W/F maxima. It
retains the sole completed journal outside the active operation directory and
checks that inspection and new creation require reconciliation. It verifies
the owner, counter, index, record, retained journal and directory inventories.
The 300000ms numeric wall stays fixed.

The `native refuses to repeat a create with a missing journal in otherwise retained history`
control uses a 45000ms fixture/test ceiling and 3/1/1/0 M/R/W/F maxima. It saves
one of two completed journals outside the operation directory, then verifies
that inspection and exact create retry preserve the two original records and
their counter.

The `native reserved create requires the earlier record creation journal`
control in `tests/local-work-item-recovery.test.ts` uses a 45000ms fixture/test
ceiling and 2/3/2/1 M/R/W/F maxima. One native counter interruption retains the
reservation. Moving the earlier creation journal makes resume refuse before
advancing the counter. Restoring that journal lets the same reservation
complete with its original identity and number.
