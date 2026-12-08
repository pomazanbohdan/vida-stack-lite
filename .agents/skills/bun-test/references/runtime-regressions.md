# Runtime regression scenarios

Use the affected scenario from the canonical [regression contracts](../../../../packages/agent/docs/research/test-regression-contracts.md). These notes help choose and drive the existing fixtures.

## Source binding, history, capture and package transitions

For stopped-source and forward-authority path refusals, follow the regression
contract's path-binding and unchanged-fixture evidence requirements.

For Initial Source binding-checkpoint paths, reuse the queued TaskSource fixture
named in TESTING's shared-helper contract. An issued same-work action remains
UNKNOWN and correctly blocks writer resolution; queueing behind a real peer
can create the checkpoint without an own action. Preserve the peer's issued
action and use the original configured writer verifier for the positive path.
Do not manufacture a checkpoint or settle UNKNOWN merely to reach a counter.

For TaskSource history after corrective execution, use the native terminal
attempts as the witness oracle. First advance Work through an actual supported
CAS when testing a later history reader: corrupting the exact successor version
correctly trips its checksum before the intended prefix guard. Retain that
failed premise. Compare every table after exact restoration, and keep issued
proposals unexecuted and retained. The v2 history contract and bounds belong
to TESTING and the system specification.

For historical terminal capture, preserve the original issued item's null
observation and exact receipt-bound Journal. Seed component prerequisites before
persistence and capture; do not rewrite the captured Journal into a completed
observation. Check that continuation retains the original only in prior_journal,
preserves the completed prefix and installs one unissued review. Include foreign
issue, activation and sibling refusals plus exact retry and restored receipt
corruption. A trusted Host component fixture is not public CLI qualification;
trace whether a cited CLI case is positive or denial-only before reusing it.
For public final-assurance checks, reuse the accepted-delivery fixture and create
its declared controlled manifest before preparation. Reuse captured implementation
Source for its fingerprint; Work source-record revision has another meaning.
Check the third review report's reverse frontier before any extra resume, then
exercise exact old-version retry through the public owner.
For research preparation recovery, delegate to the real activation owner before
injecting a one-shot failure at the next activation. Keep the actual `preparing`
Journal and issued IDs instead of manufacturing rows. Compare the history's exact
committed prefix and decoded uses after recovery, then exact bytes after denied
reissue. An ImplementationResult consumer at issue time is checked in the returned
issued packet; it does not require completing an unrelated validator wave.
For an initial-Source continuation, keep its controlled expiry clock through
writer preparation, report and owned close, then restore it. Restoring real time
between continuation and writer acquisition can correctly fail lease regression.
For paused read-only replacement, reuse the maintained pause helper and public
repair ingress. Its request-only issued payload differs from ordinary run actions;
validate those actual fields. Preserve the original UNKNOWN and use separate
exclusive files for foreign and accepted reports. Check normalization bytes at
the returned record path, with no additional scan or whole-tree hash.
Group initial-Source heartbeat and report controls in that same fresh writer
fixture. A denied heartbeat does not complete its already-issued writer, so it
cannot authorize root removal. Close failure, pending outcome or failed assertion
retains the fixture. Budget and resource-custody gates stay with TESTING.
For native image-mount controls, reuse the maintained capture/group observer and
mark the fixture complete only after terminal and filesystem assertions pass.
Keep raw failed streams and receipts. An afterEach hook alone grants no cleanup.
For new trusted cooperative coverage, follow TESTING's ordinary same-user
contract. Keep fresh owned fixtures, exact captured inputs and bounded process
completion; do not reuse or settle old UNKNOWN resources. This does not establish
hostile-process isolation or qualify an unimplemented trusted runner.
TESTING permits one first full timing measurement of new trusted Source only
after the other admission prerequisites are met. Keep the existing budget and
reserve; a measurement is not automatic acceptance, and timeout remains UNKNOWN.
For a qualified closed runtime root, keep bwrap namespace status on its dedicated
controller-owned FD3 channel. FD1 consumes the child's stdout and cannot serve
both contracts. Root verifies namespace-init terminal proof and unchanged inputs;
this never settles an older UNKNOWN or permits reuse of its writable resources.
For terminal synthesis, use the supported research_light DAG and actual public
reports with its returned source catalog. Join the completed journal plan to the
artifact path/hash and observation/issue IDs, refuse changed bytes, restore them
exactly and verify same-version retry. A null journal step alone is not success;
exercise non-success engine states and mismatched observations as refusal controls.
For terminal delivery, reuse a completed native bridge fixture before final assurance
creation, assert current Source-bound instruction and unchanged Host/Journal, refuse
changed Source bytes, restore them and verify same-version instruction retrieval.
Keep failed fixtures and native receipts without replaying their reports.
For a native multi-assignment research wave, configure the assignments before
admission, activate the whole wave before exposure, and retain each actual
normalization and artifact admission. Use distinct action-bound tool-call refs
and topics. A captured pending continuation needs both exact admitted
predecessors. Test changed record bytes before and during authorization, missing
repository binding, detached refs, retained exposure and pure history reads.
Do not replace that positive path with a component fixture containing only refs.
For Host package-transition tests, reuse the single-resource beforeimage fixture.
It supplies an actual captured old snapshot as controlled input and restores the
snapshot spy before the current-package frontier and recovery checks. Unchanged
resources keep their verified reader. Do not replace package-root guards, install
the copied resource, insert qualified history rows, or claim native qualification.
Its scoped callback receives an idempotent restore operation for a case that
must finish old-bound native setup before opening the current-package reader.
Configured normal endpoints require distinct old/current runtime digests; use
the captured old resource and current snapshot, not equal digest placeholders.
Keep the prior resource reader bound on the old endpoint verifier and preserve
the report recovery's exact frontier/runtime digest join.

## Workflow fixtures, refusals, retries and custody

For the configured Source singleton refusal, a fresh typed trusted Host CAS can
reach the native verifier while its Journal is absent. Use actual current
config/runtime/artifact bindings and the real composition/reservation owner;
prove the null-Journal read followed by the resolver's native Host read and a
complete no-write afterimage. This is component input, not CLI admission proof.
For the corresponding TaskSource singleton refusal, create its genuine unissued
Journal with public sync before fresh Host CAS, then prepare through the native
owner. Save the no-write baseline after preparation, which legitimately persists
metadata. Keep that Journal prerequisite separate from Source's nullable Journal.
For a principal retry race, use ordinary admitted synthesis/prewriter preparation;
an InitialSource receipt pins additional lineage that decision insertion can
invalidate before the intended guard. Native session reservation acknowledges
commit_unknown before Journal issue. Reconcile only the actual known-uninvoked
attempt with matching proof; never infer no effect from a null issue alone.
Count and forward real dispatch/CAS service boundaries. Use a separate configured
store/capability at the resolver's awaited open boundary when a synchronous reader
cannot await the transition; preserve the original open result and the immediate
post-transition native afterimage. Share the fixture clock and existing case
budget. Removing an unnecessary subprocess avoids startup and JSON/capture costs;
it does not retroactively settle a retained child timeout. Retry permits change
the context digest even when the actual WorkItem, input and request digest match.
Record actual native reads before asserting denial; an orphan coordination
ticket can reject a missing Work before the intended resolver guard. In a
test-owned Host-disappearance fault, remove the exact Work/coordination pair
atomically and restore both exact rows. Keep the native reader's guard intact.
For a real peer-admission race, follow TESTING's post-transition snapshot rule.
The approval caller reads lineage before the resolver; arming there tests the
supplied-snapshot boundary. Arming after the resolver's first native Journal
read targets its later policy reread. Keep both actual peers and obtain one
fresh successful reservation after the refusals. Do not infer either boundary
from a raw total count of Host or lineage reads.
For early-phase stale controls, retain actual admission and intermediate planner
snapshots with their original CAS versions; do not construct a different phase.
A retry preparation should reference the actual native planner artifact when
testing the transition after reference reuse. Assert the attempted transition
and complete unchanged native state after CAS refuses. This checks stale-input
denial, not successful preparation of a fresh earlier-phase Work.
Keep copied wrong-generation recovery artifacts as negative input at new owned
paths. Validate the genuine current authority, preserve original recovery bytes
and native rows, and require missing-original-planning refusal. Such a control
does not establish a native later correction generation or accepted history.
An active same-work TaskSource proposal creates a native binding checkpoint,
but its issued UNKNOWN action still blocks Source-root resolution. Preserve and
test that refusal; do not synthesize a no-effect report to reach later policy.
Use the supported queued-resource producer, which has no issued own action, for
the later checkpoint composition. A direct checkpoint read is not private digest
coverage. Keep that claim pending until the complete report records the arm.
Before extending a code-workflow fixture, inspect the loader's complete stage
and profile predicates. Its pre-development validation permits only the exact
configured prewriter. For an observed/pending peer wave, select the existing
high-risk two-prewriter route before admission and report a typed preparation
through its maintained helper. `source_write: false` alone does not establish
the UNKNOWN-readonly predicate: a validator policy containing `test.read` is
outside that predicate. Narrow the fresh fixture's profile to the actual
read-only/no-egress policy; do not weaken the product guard. Serialize fresh
transformed YAML without duplicate-object aliases, which the loader forbids.
For unchanged callable bodies in a changed file, reuse retained report geometry
only after an exact body/relative-location comparison and current transitive
prerequisite review; this navigation proof never changes measured counts.
An empty missing-function group does not mean there are no uncovered statements
or branch arms. Read each exact counter and its own retained gap list before
classifying the contour or asking for another scan.
For the report-only gap map, `rows` contains missing functions; use `branch_gaps`
and `statement_gaps` for their own counters. Read the map file, not its producer's
stdout summary. Pass an explicit
output path to the existing mapper; if it already wrote the current map before
an observer fails, recover that file instead of rerunning the report producer.
Start an exact-counter disposition review after the current complete report has
refreshed that map. Earlier producer
research remains provisional. Resolve the report path from the map's `report`
or the stage's `publication.json`; do not retype long execution-image identifiers
or infer staleness from an optional absent commit field.
Use the existing gap mapper and generated Markdown projection for bounded reads.
For terminal outcomes select explicit scalar fields; never dump a raw report or
every dictionary key. Coverage/function arrays and digest catalogs can expand to
megabytes even when top-level arrays were filtered. Truncation limits tool output,
not the cost of producing it; inspect a bounded shape before an unknown schema.
For process cleanup, prove detached-descendant termination and reaping separately
from owned process-group closure. A zombie has no useful command line; a native
test can assign its own unique kernel `/proc/self/comm`, confirm it before exit,
then check that name after completion. Bun's process.title is not that kernel
comm. Keep namespace-init and outer-launcher reapers under their existing owner;
do not signal old PID-1 zombies or alter original custody receipts.
Before removing a guard as dominated, verify the exact schema's minimum list
length and the validator's empty-list semantics. Reference checks using `every`
can pass an empty list without proving that a later lookup has a seed. Preserve
the guard and exercise the public refusal when the preceding contract allows it.
Distinguish validated stored state from a public builder's unvalidated DTO input.
Keep malformed negative DTOs outside persistence and authority; require the
public refusal and exact native beforeimages, not an accepted fabricated state.
For untyped SDK runtime refusal, an explicitly malformed raw DTO can use the
existing bound-method `Reflect.apply` convention. Keep nonnull TypeScript API
contracts intact, discard the result, and prove the verifier was never called,
native rows/schema stayed unchanged and the transaction closed. Do not cast the
DTO into valid input or use a snapshot helper that needs an absent Journal table.
An omitted compatibility/history field in a corrupted current receipt can prove
a fail-closed reader path. Preserve exact guarded restoration and label that
negative evidence honestly; it does not establish genuine legacy acceptance.
For UNKNOWN recovery, check the original and effective report's own integrity
and their status relation. An outer payload digest or a valid effective report
alone does not prove that both retained reports are consistent.
After a configuration continuation, use the Journal owner bound to that current
configuration. A ledger facade retained from preparation still checks its old
config and can reject before the intended test boundary. Reuse the current facade
already needed by the subsequent positive control.
For a configuration-race refusal, keep the old facade's freshness check. Compare
the exact native Journal rows when the deliberate configuration change makes
that facade reject, and assert its rejection separately. A completed native
admitted-context read proves more than observing its first Host lookup.
For an identity-transfer regression, use a fresh live preparation whose Source
still matches its accepted scope. Initial-source continuation retains protected
original scope and intake; those bytes cannot simply be reused for a fresh
identity after Source changes. Exclusive ownership rules out simultaneous
claims, but does not rule out a supported suspension followed by fresh admission.
After a genuine maintenance acquire/release before fixture admission, reopen the
configured ledger before creating Work or its bridge. Its opened generation is
immutable; releasing the fence does not refresh an existing handle. Keep this
setup optional so ordinary fixtures do not add an await or reopen. Preserve the
failed stale-generation fixture and exercise the original positive path afterward.
For continuation-context coverage, keep the retained engine's original context
and project successor requests with the actual evolved Source scope. Assert that
the new context derives a different run identity before opening the real bridge;
an unchanged scope can short-circuit the compatibility route under test.
At an awaited verifier-to-transaction boundary, a deliberate exact-row deletion
can test the later native recheck. Restore only the captured absent key with
guarded insertion and compare every original column before the success control.
Before composing continuation fixtures, check actual lease resources and
retained engine context, not just compatible receipt types. Code-only adoption
requires sole execution-only ownership; a configured frontier may hold file
claims. An initial-source successor may preserve an engine's original input
context. Do not weaken those guards to make a fixture composition pass.
For real post-report engine progression, use the actual package endpoint and keep
the bridge open. A Host-only readonly preparation is not an accepted Journal item;
retain that history proof in its existing case and keep the separate next-wave
case bound to real completed Journal observations. Omit unrelated peer setup only
from that independent case, preserving the peer controls in their original cases.
A checksummed stored receipt can reach a history operand before its structural
validator. Trace actual evaluation order before proposing an objective skip;
exercise a refused, exact-CAS-restored corrupted row when that path is reachable.
Do not assume a receipt validator checks lifecycle authority merely because it
checks lineage. A refused historical-reference probe may need the original and
successor arrays changed equally and their existing Work/request digests rebound.
Require the later authority refusal, exact Host/Journal/DDL beforeimages and
guarded receipt restoration. Reuse the two-table typed fixture owner for this
corruption and the delivered-Journal probe; never accept the altered history.
For recovery history, a real prior readonly attempt alone does not bypass a
transaction-local projection shortcut. Use the supported changed runtime proof
and assert both preserved history and the changed binding; distinguish the
successful read from a tamper refusal rejected earlier.
For stale-owner reader tests, suspend through the actual public producer and
restore only the observed changed fixture rows with exact post-suspension CAS.
Check the producer's full predicate: an unissued current item does not mean its
completed history is empty. Preserve the original positive path after restoration.
A callback that removes lineage may be rejected by intermediate progress/admission
validation before a later reread. Assert the observed refusal and rollback, and
trace that earlier guard before claiming either a branch visit or an objective skip.
For a collector's false arm, inspect nonmatching entries as well as duplicates.
A valid public append can create an old-binding artifact that a proposed successor
must reject later. Use real copied artifact bytes and its public Host CAS, require
the refused transaction to preserve its beforeimages, then restore only exact
changed fixture rows before the original success control. This is refusal
coverage, never an accepted manufactured continuation or an objective skip.
For malformed sibling projection controls, reuse parser-valid research fixture
fields, register its root with the enclosing failure-retention owner, and keep
invalid history inside a refused or explicitly fault-aborted transaction. Compare
native Host/Journal/DDL beforeimages and restore the exact injected row before
the original success control. A source-derived visit remains a hypothesis until
the complete contour report records it.
Register a constructor's root immediately after allocation, before its first
write, through the fixture's existing onRoot convention. An expected setup-error
control uses the ordinary case owner: retain on real case failure, then permit
normal cleanup on PASS. Forcing the retained-root list from a passing control can
unnecessarily retain the entire enclosing installed fixture. Keep original failed
attempts and their custody unchanged when correcting this test behavior.
Before declaring a fixture absent, inspect every test path in the contour's
existing selection. A missing direct call in one selected file is not a contour
prerequisite GAP; another selected file may own the real producer and fixture.
Trace the actual report dispatcher rather than infer it from a stage's role.
A synthesis item with a real Host reservation can enter the completed Source
report boundary. Conversely, a reconciled unissued action can resume through its
ordinary unreserved report and leave the exact ticket fence for a later writer.
Prove that later writer's different slot, null predecessor and exact retained
retry lease through the public producer. A released ticket observed after the
report does not show which ticket was current when that report was accepted.
For a pre-report refusal, stop an opt-in fixture at that verified boundary instead
of preparing unrelated later workflow stages; preserve normal failure retention.
For completed-report retry assertions, the failed-final fixture's existing
`verifyNoEffectReport` callback still precedes the Ledger report. Submit the actual
observation through that public report owner before checking ownership release;
then assert exact replay without continuing unrelated validation phases. Return
the case's completion predicate when cleanup must retain a root after its deadline.
The helper evaluates it after bridge/database closure. Check that the returned
predicate is consumed; an early body success must not discard a late failed root.
Trace an exact report retry's early return before assigning coverage credit. It
can prove public parsing, recorded-observation retrieval and unchanged inspected
state without executing the downstream normalizer. For the paired conflict,
change one submitted field and recompute its ordinary envelope digest, then
restore the original file in finally. Reuse the same genuine admitted attempt.
For a serial negative DTO matrix that changes only its request file, reuse the
initial complete owned-tree baseline and any stable fixture digest. Derive each
expected request entry from the bytes actually submitted, then compare one fresh
complete afterimage. Avoid a second beforeimage walk and separate config/init
reads that duplicate the same oracle. Do not carry that baseline across a real
state transition or a fixture whose prior refusal was not checked.
Trace a nested reader's key policy before calling extra metadata invalid.
Represent raw malformed text and structured request mutation as alternatives in
the case type; retain exact optional-property checking rather than populating
an optional callback with undefined. Allowed shapes need a later malformed field
when the test must stop before an authority or operation boundary.
For a composed Host lineage read, reuse its atomic view and captured versions.
Do not rebuild the join from separate readers or serialize already validated
large receipts under a smaller generic byte limit. A test-only policy adapter
on the same DB must preserve the original store's workflow verifier; keep it as
a separate view when it only prepares/issues TaskSource metadata. Follow
TESTING's native resource-history rollback and checkpoint controls.
For a stored-history refusal beyond the generic Work validator, start with real
different-slot attempts and change only the intended fixture row. Preserve the
actual report reservation and observation. Keep corrupted-input evidence distinct
from a genuine producer; do not add invented accepted attempts to reach a guard.
Reuse the row-corruption owner for original, denied and restored Host/Journal
beforeimages, revision/digest CAS restoration and preservation of body/cleanup
errors. After restoration, accept the unchanged original report as the positive
control. Keep retry evidence paths exclusive across all slots in the same fixture.
After moving proof setup between cases, check the next report for lost closure
and branch visits even when every case passes. Preserve required queued/active
states in compatible existing cases and keep their original per-case bounds.
Distinguish an absent table from an absent positive-attempt row in a populated
table. Prefer an extra read in the existing real producer fixture, preserving
its row oracle, over another setup or a fabricated empty success table.
Check which tables a shared snapshot helper requires before choosing it for an
absent-storage refusal. Reuse prepared Host-row and catalog queries when no
Journal table exists; do not create storage merely to satisfy the test oracle.
Before adding Host unit history to a composite, check later Journal acceptance
requirements. A completed Host readonly result is not an accepted Journal item;
keep that probe in a compatible existing case rather than weaken recovery.
Use descriptive string labels for parameterized proof cases and check the
expanded native names. Boolean inputs with `%s` can retain identical literal
labels on the selected Bun; distinct assertions alone do not give distinct names.
Bind every alternative of a grouped test-name filter to its exact declaration;
several passing alternatives can otherwise hide one absent alias.

## Regression setup, authority and producer observations

Trace the complete producer before choosing a state-version oracle. A stable
payload digest can accompany an increased CAS revision. Assert those separately
and pass the returned version to the next operation; do not infer version identity
from unchanged content or from a helper's first half.

For a lease-race regression, distinguish an attempt's recorded `retry_lease`
from the Work's actual renewed lease. The Host reconciliation transaction and
the Journal-bound local renewal are different steps. A same-assignment retry
must already match its persisted retry fence before the approval resolver runs;
that retry alone cannot provide an intervening principal change. Check the
actual exported producer names and the completed native Work/lease afterimage
before preparing a race based on an assumed transition.

For a shared reference classifier, test the matching facts and vary each field
independently. Keep caller cardinality, revision and policy checks in their
original order. Lifecycle `current()` also filters `source_revision`, so it is
not interchangeable with a four-field approval classifier. Register a new
production helper in the selected contour's Source set; unit coverage of that
helper does not establish coverage of its callers' native refusal guards.
When that addition changes a recorded contour's Source set, retire the original
selection and register a successor name before measurement, as TESTING requires.
Keep the full tests and original frozen ceilings; never relabel a retained report
or relax the merger to accommodate a changed historical scope.

Pair overlapping-owner refusal with an active disjoint-owner control through
the fixture's existing public admission. Require nonempty ticket resources and
exact agreement with its active claim. Keep current
CAS after admission and exact peer Work/file preservation through success and
retry. An unstarted disjoint peer needs no extra bridge, synthesis or issued
workflow. Coverage of the visited predicates still needs the matching report.

When a regression specifically needs another Work's real Journal, an admitted
peer alone is insufficient. Check the producer's intake and live-owner contract
before launch: `preparePeerAdmission` omits intake by default. Declare the peer's
own raw intake before public admission, then use the actual configured ledger
and bridge to prepare a nonempty suspended first wave. Keep issue/observation
null and reservation absent under their actual schema, close its bridge before
repair, and preserve the peer's exact native rows and owner rights. This is
prepared foreign Work, not another attempt or provider execution.
The supported initial `start()` may prepare a Journal with null Source scope;
assert that exact state and stop before issue. Do not clear an already-bound
scope on resume. For mixed legacy/current repair, inspect after the controlled
Work alteration while the genuine Journal is still current, then continue the
existing both-legacy case. Capture governance/history before that first phase
so an inspection defect cannot become the later expected beforeimage.

Before removing an impossible canonical-equality comparison, retain any canonical
admission it performed on the transformed postimage. Added fields can cross a
node/byte limit even when the preimage fits. Reuse the existing value validator
when only validation is needed; unchanged-state and real migration controls
must still preserve raw CAS dependencies and issued/UNKNOWN semantics.

When repeated verifier reads protect a precommit freshness boundary, retain them.
Reuse the genuine fixture and change one owned input between the initial proof
and final recheck; assert the intended denial, exact restoration and unchanged
Host/Journal/receipt state. Preserve primary and restoration failures through the
existing cleanup owner. A repeated live check is not automatically duplicate work.
For repeated CAS denial oracles, typed exact native row beforeimages can avoid
repeated API decoding. Keep real API validation before/after the batch and after
success; preserve receipt, file-effect and unchanged-state checks for every denial.
Before comparing snapshots across Host, Ledger resume and recovery artifacts,
read their declared shapes. Compare exact version/state fields and assert each
API's own metadata separately: Host attempt and Ledger resume_status are different
wrapper fields, and the recovery artifact stores neither wrapper.
When a fixture already owns a configured ledger, expose that actual ledger and
its typed existing producer input for an additional proof. Do not reopen its DB
or repeat its engine setup. The original fixture retains close ownership; a
borrowed ledger is not a new handle to close. Prove initialized corrective
reservation settlement with the exact Journal and unchanged Host. This does not
cover start or any engine execution.
For a separate corrective-start proof, open the real configured bridge with its
persisted correctiveExecution and current source scope. Keep earlier claim and
retry oracles before that preparation. Stop at the suspended unissued wave,
check exact run/Journal agreement and terminal producer results, and close the
bridge through the async dual-error owner before the fixture closes its ledger.
Prepared requests do not prove provider execution or authorize effect replay.
For rollback failures, use distinct body/artifact/SQL sentinels, including thrown
undefined. Assert exact ordered error identities and original cause, persisted
rows/files, transaction state and later admissible entry. Keep an instance-local
driver spy distinct from native disk-failure proof; restore it and settle the
fixture-owned transaction before closing or deleting its root.

For YAML/configured-root fixtures, follow [TESTING's fixture contract](../../../../packages/agent/TESTING.md#new-and-modified-files).
Use the bound config's registered and allowed projects; verify targeted negative
mutations actually occurred before testing rejection. Keep portable-template
and configured-root checks distinct from complete coverage qualification.
For mutation fixtures, prefer the sealed `AGENT_RUNTIME_TEST_CONTEXT_ROOT` over
the parent repository root. Keep parent Source/tool input resolution separate;
verify the fixture's exact bytes and layout through the existing runner owner.
For synthetic coverage fixtures, a tool input can also be maintained Source.
Use valid inert TypeScript for those bytes and preserve the untrusted marker.
Reuse the captured-module union owner for exact-path deduplication; keep category
digests and the independent alias checks intact.
Real runner fixtures await `prepareCoverageRunnerInputs` and its bounded runtime
closure capture. Do not maintain a second transitive import list. Keep explicit
computed-module seeds, which static imports cannot discover. Synthetic fixtures
derive declared Source/tool overlaps from their input owner. Configured-context
fixtures use a real `packages/agent` layout and the declared repository context
files; unrelated temporary directories cannot represent that admitted namespace.
For stateless import-time subjects, follow TESTING's body-local synchronous
fresh-loader method. Query spelling alone proves neither fresh identity nor ALS
attribution on Bun1.4.3. Verify the actual generated mutant, snapshot interception
and exact body-owned activation; a direct suite pass or static review is insufficient.
Reuse one typed test-local operation forwarder for a stateless subject invoked
from multiple bodies. Load the exact subject synchronously before the operation;
never rely on registration order or a different case's fresh load for attribution.
For opaque-capability modules, preserve their namespace and registry. TESTING's
immutable-string consumption tracking qualifies supported import-time constants
through their actual body-owned reads; never substitute a fresh module or dummy
utility call. Unsupported initialization evidence remains UNKNOWN.

When a maintained Host callback already exposes the validated operation and CAS,
reuse that actual typed input for pure negative variants. A generic JSON-shaped
preparation result still needs validation; do not spread unknown fields or cast
them into authority. Preserve native beforeimages and scope the result to the
component boundary actually exercised.
Before declaring a peer fixture prerequisite missing, inspect its existing
builder: Host admission and Journal initialization may already be present.
Reuse that state through public preparation, then distinguish prepared metadata,
issued actions and observed effects. Preserve both native rows and preparation
rows across read-only controls; do not manufacture a successful action to cover
an absent-binding path.

For Source-beforeimage fixtures, reuse `tests/helpers/source-beforeimage-fixture.ts`
to serialize bytes from the existing successful capture. Keep capture A distinct
from each later current Source capture B and its inventory. A capture is not a
post-apply CAS observation. Preserve returned buffers privately when a reader
may reuse mutable storage; test same-buffer changes as well as distinct buffers.
Check actual parameterized reporter titles on the selected runtime. Named labels
must distinguish values whose serialization collides, including null/NaN/infinity.

For later native Host assurance, first check the maintained fixture's supported
outcomes before introducing another workflow setup. Readonly unit reports may
reuse its genuine Journal report and conditional engine resume; preserve writer
completion and delivery preparation effects. Reject unexpected Host reservations.
Test changed artifact bytes with exact restoration as well as changed supplied
digests; those controls exercise different obligations. For foreign packet
binding, derive internally consistent action IDs before testing the later Host
guard, so earlier identity validation does not mask the intended refusal.
For native prewriter reports, reuse the maintained typed preparation builder;
opaque summary text accepted by a stored-row lookup control is not a valid
preparation report. Observe lifecycle attachment separately from Journal changes:
a planner report can legitimately advance Work before the engine wave resumes.
For a stale-read race, retain an actual earlier persisted snapshot, return it
only for the initial read, and let the real store enforce current CAS. Assert
the exact conflict and unchanged live state before a healthy retry. A fabricated
Work or version is not this control, and the stale snapshot grants no authority.
