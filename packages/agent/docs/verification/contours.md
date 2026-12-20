# Contour qualification

[Testing policy](../../TESTING.md) · Required only for the affected scope.

### Gitless contour execution

`tooling/contour-stage.ts` forms a gitless execution image from one clean Source
commit through the existing bounded capture. It preserves tracked blob identity
and executable modes. The selected contour stays focused; the complete maintained
runtime Source, full maintained TypeScript compiler files and module configuration
are extra tool inputs, not extra numeric
coverage. The image has no `.git`, worktree registration or dependency copy.

#### Trusted coverage and native isolation

The owner approved ordinary same-user execution for new trusted, cooperative
coverage runs on 2026-10-28. The maintained producer uses one Bun command and
its existing capture, validator and exact input inventory. A trusted host does
not promise protection against an unknown hostile process with the same user.
Use exclusive new fixtures and outputs, preserve the existing per-operation
ownership and bounded child lifecycle, and do not access, reuse, settle or
replay resources fenced by an earlier UNKNOWN. This assumption does not resolve
or change that UNKNOWN or its `resource_safe_to_advance` value. Hostile-process
contracts remain visible, separately qualified on their native capabilities;
mutation and untrusted input requirements remain unchanged.

The selected stage now routes the exact captured `bun-cli-run` coverage selection
through the trusted command. This implementation remains unqualified pending
scoped verification and independent review; it has not produced a report. A
timeout, incomplete capture, mismatched Source or unknown child remains a refusal.
Exact F/L/S/B, inventory, frozen CC/CRAP and the 300s/30s/330s budgets are unchanged.

The owner approved a portable trusted-coverage path on 2026-10-27. The
2026-10-28 decision above supersedes physical hostile same-user exclusion for
new trusted cooperative runs. The portable path is not yet qualified. Other
stage selections continue to use the existing isolation route. Existing UNKNOWN operations and their resources
remain fenced.

Trusted coverage means the exact maintained Source, tests, tool inputs and
producer selection captured by the existing image and inventory owners. It is
limited to the reviewed ordinary coverage lane. Mutation, rewritten or untrusted
test/code inputs, arbitrary selection, externally injected commands or unreviewed
overrides are not trusted coverage. A caller-provided label is not proof of
classification. Reject an unknown, changed, incomplete or mixed selection before
launch. Reviewed native integration and fault-injection cases remain required;
their effects must satisfy the same run-specific custody contract.

The prepared trusted command builder refuses ambient `VIDA_CACHE_ROUTING_SOURCE_ROOT`,
`VIDA_CACHE_ROUTING_BASELINE_ROOT` and `VIDA_CACHE_ROUTING_DEPENDENCY_ROOT` before
allocating scratch, including empty values. The maintained fixture then uses its
captured bundle defaults; standalone fixture overrides retain their own contract.
The stage applies the runtime environment allowlist to the trusted child and
uses fresh stage-owned temp, home and cache directories.

The trusted stage forms a linked dependency image in an exclusive per-run image
namespace. It refuses explicit image-manifest reuse for this lane. Its manifest binds the exact target and directory identity; formation,
reuse, loading and post-run verification check the link and target. The stage
checks the captured Bun version and clean current Source commit and tree immediately
before spawning, and requires the exact selection and fresh output/coverage/temp
directories. It records the identities
of its executable and owned roots before launch and checks them after completion.
A previous image namespace or populated output cannot be reused as a fresh trusted
stage. If publication succeeds but its subsequent diagnostic output fails, the
stage records the completed publication and the output failure separately.

The two direct Bun stream-cancellation tests await their own child exit and check
the opposite stream. The SQLite holder observes its expected termination and close,
retaining its fixture on unknown. The prepared and issue CLI roles keep their
existing group receipts, and the cache refusal keeps its native stage assertion.
The cooperative contract uses these actual outcomes and the enclosing owned group;
it does not demand both streams from a deliberately cancelled child or add a new
fixture observer. This does not claim hostile descendant containment.

The Root-owned run uses exclusive fixture, output, coverage and scratch resources.
Before launch, the owner accounts for the maintained invocation's writable
paths, aliases, shared stores, external effects and known descendants, with
run-specific ownership and terminal evidence. New runs do not access or reuse
fenced resources. Trusted same-user execution does not assert kernel-enforced
exclusion against a hostile same-user process; unknown ownership, missing
required completion or an unaccounted effect remains a GAP. Physical identity
and freshness checks required by production authority remain at their effects.

Portable terminal and capture evidence binds the actual run, selected Source,
tests, tools and runtime to complete untruncated stdout/stderr and observed
terminal outcomes. The applicable owner must account for the producer and its
known owned children and effects and establish resource custody; unsupported,
missing, stale, mismatched or unobserved evidence denies acceptance. Every
required test process must complete successfully, with no failed test or
collection error. Native fixture children must have their expected terminal
outcomes, including deliberate nonzero refusal controls. An explicitly asserted
timeout or signal control passes only with its expected outcome and proven
resource closure; an unexpected timeout, signal, compile/runtime failure or
UNKNOWN cannot qualify the run. None is a mutation kill. Failed, interrupted
and UNKNOWN evidence remains retained.

Exact F/L/S/B, the full selected Source/test inventory and the existing validator
remain unchanged. A partial or targeted run cannot update qualified counters.
Mutation and other untrusted execution continue to require separately qualified
physical containment and native controls. A completed trusted run never resolves
or replays an older UNKNOWN. The one 300s command budget, its 30s reserve and
the existing 330s outer envelope remain unchanged. Timing headroom remains a
separate gate. For the first measurement of a new trusted Source, the owner may
run one full selected contour without previously established timing headroom for
that Source, but only after all other admission prerequisites are actually met.
The unchanged budget and reserve apply. The resulting elapsed time is evidence, not automatic
acceptance: all coverage, binding, terminal and custody checks still apply. A
timeout remains UNKNOWN and its evidence and resources remain retained. This
does not authorize replay or alteration of an earlier fenced UNKNOWN.

The native mount control uses the shared command capture and owned process-group
observer. Retain its fixture, raw streams and launch/execution records on any
failed assertion or incomplete outcome. Cleanup requires a successful case,
complete untruncated capture and observed group closure. Keep its3s deadline and
1MiB per-stream bound. Reuse captured byte counts instead of rereading empty logs.

An independently qualified closed runtime root can replace the host-root view
without changing the producer. The setup utility `tooling/quality-runtime-root.ts`
accepts an explicit JSON recipe with files, optional data and dependency_root.
Each file names an absolute source and logical target. Materialization is exclusive,
captures regular file bytes/modes once, rejects dependency sockets/special nodes
and pins the resulting manifest. Reuse checks the owned file and directory
identities rather than walking or hashing the full installation again.

Pass both `--runtime-root-manifest` and `--runtime-root-sha256` to the existing
stage after native qualification. The child starts from an empty read-only root,
with private user/PID/network/IPC/UTS namespaces, explicit readonly runtime files,
the existing image/dependency mounts and fresh durable writable paths. Its
environment uses the declared allowlist and owned lane values. No ambient host
configuration, socket or extra descriptor grants effects authority.

Native bwrap status uses dedicated FD3, not stdout. The controller owns its
exclusive sibling file outside child-writable mounts. The child does not inherit
that channel. Preserve child-start and namespace-init exit records separately
from stdout/stderr. Missing or mismatched status, close failure or changed inputs
denies publication. Timeout/UNKNOWN and all old safety flags keep their meaning.
Manifest possession alone is not qualification. Independently review native
namespace, denied-effect, local IPC, descriptor and direct PID1 terminal controls
before focused callers, and require their terminal evidence before a full stage.

The first stage accepts `--image-store <absolute directory>`; its retained request
and launch contain `execution_image`. Pass its `manifest_file` and caller-held
`manifest_sha256` as `--image-manifest` and `--image-sha256` to subsequent lanes.
Reuse validates the same captured files and selection without walking live Source,
rebuilding an AST/inventory or capturing new test inputs. Coverage, frozen CRAP and
mutation must use the same image. A changed Source commit needs new evidence; an
older image remains evidence only for its declared original commit and inputs.
The global `test:contours --all|--unclosed` campaign caches one image per contour
and retains its existing single-commit selection contract. It publishes each lane
once through the same native reader; no second final report import is needed.
Only unstaged changes to the existing `CONTOUR-STATUS.json` and `.md` derived
outputs are allowed during new image formation. They are never captured numeric
inputs. Every other dirty/staged/untracked path remains denied, and all captured
tracked bytes still have to match their published Git blobs. Selected mutated
subjects belong to Source inputs, not duplicated tool inputs; descriptor readback
continues to reject drift in every genuine tool file.

The Linux launcher binds captured inputs and the shared dependency installation
read-only, then hides live Source behind an empty read-only mount. Only the image's
`coverage/`, `.tmp/`, the owned stage and scratch namespaces are writable. They are
excluded from the captured input set. Root verifies image bytes/modes after terminal
custody and validates reports against that image. SDK formation receipts retain their
original bytes and owner; the image records their digests. Frozen CRAP reads a bounded
native-Git baseline/budget capsule with a caller-held digest, without live Git fallback.
The launch receipt retains the exact lane-specific environment overrides passed
to the child, including the frozen capsule path/digest and coverage report path.
Do not serialize the inherited process environment or its secrets into that receipt.

Configured coverage tests get one mutable caller fixture per run, formed from the
same four captured repository context files through the existing mutation-context
owner. Runtime configuration reads keep their CAS guards inside this fixture;
the captured Source image stays read-only. The producer and validator derive the
fixture path from the selected image package root, native run UUID and focused/full
namespace. Both child root variables name this fixture. Validate its exact layout
and original bytes after tests and before configuration freshness admission; never
select a caller root from a report's `repository_root`. A fixture is not shared
across runs and carries no consumer DB, lease, attempt or Runtime acceptance.

The dependency binding records lock/pin and installation directory identity; it is
not a new full-tree content attestation. Preserve existing executable/external-module
checks. Root fences installs and dependency edits until every dependent producer has
observed closure. Numeric producers remain serial; three agents are repair/review
lanes. Build/install still run no suites. The storage admission threshold is unchanged.

New stage outcome v2 separates `source_commit`, `execution_image` and
`image_inputs_unchanged`; never reinterpret these as legacy live-Git
`commit_unchanged`/`clean_inputs`. Historical v1 receipts retain their original claims.
Retain partial images, failed formation and every original FAIL/TIMEOUT/UNKNOWN.
Do not repair an image in place or automatically remove old measured worktrees.
Reclaim only terminal, dependency-free derivatives under the existing retention rule.

### Rolling contour repair cycle

Work on one contour at a time. Apply the current
[project ownership and check policy](../../../../AGENT.sidecar.md#development-policy-and-checks). Keep its product
fixes, tests and exact coverage in its lane. A blocked contour stays open and paused
while work on the next declared contour proceeds, including scoped implementation,
tests and serial coverage after its own admission. Resume the blocked contour at a
safe atomic boundary when its prerequisite is available. Root integrates, runs
checks, admits numeric results and owns Git. Any delegated work
must remain inside its assigned contour, with one writer per shared file; do not
start duplicate suites, scans, hashes or inventories.

Choose each correction packet from the latest attributable report and its existing
inventory. Group related success, refusal, retry and restoration obligations around
one maintained fixture when its state transitions genuinely reach them. Prefer a
reachable causal path over isolated helpers ranked only by missing-function count.
Bind each zero function to its exact mapped expression before choosing a fixture.
An uncalled refusal callback does not imply that the successful parent path is
untested. Check the existing native pass row and launch profile before changing
selection; a mutation-only skip does not describe another coverage profile.
After TypeScript edits, run the scoped strict check and configured lint before
starting the affected runtime cases. Use the declared test/tooling tsconfig for
the changed entrypoints; chain checks with fail-fast shell behavior so a later
successful command cannot hide a typecheck failure.

Reserve a distinct log namespace for every diagnostic attempt. Use exclusive
creation or shell `noclobber`; never truncate a prior compiler/lint/runtime
failure with a later successful retry. Preserve transport failures separately
when no log was created. A corrected invocation gets a new path, not a rewritten
original. This rule applies to manual focused checks as well as producer logs.

Keep the native test exit receipt distinct from an outer shell or transport
outcome. If they disagree, retain both and qualify capture with an inert command
before repeating a suite. Neither a shell failure nor partial PASS rows replace
terminal/capture/group evidence. A wrapper correction changes no product exit
contract or numeric acceptance rule.

Once the static checks pass, group affected named cases in one serial Bun
invocation where their existing resource
and timeout contracts permit it. A pure input/schema check should precede an
expensive fixture when it can resolve the same uncertainty. Reuse current results
until another change or failure invalidates them.
For parallel shard failure, preserve and classify the native terminal outcomes
before checking the later reporting-phase budget. An observed timeout or signal
must remain UNKNOWN with its original evidence; a secondary exhausted-budget
error cannot replace it. Partial PASS rows never establish complete execution.
Run direct Agent focused checks from `packages/agent`, so its Bun configuration,
preloads and seed apply. A repository-root invocation with a package test path
does not select that profile; preserve it separately and do not compare its timing
as a qualified package-profile result.
Reconcile each edited enclosing case with its exact selected declaration before
launch. Similar family names can select a different unchanged case. Reuse the
current inventory or selected declaration; do not add a full-suite AST pass.
Include both sides of an observer pairing when the later action uses the prepared
invocation's Work or argv. Check the declared observer roles against that inventory.
A standalone acceptance case cannot verify the cross-step binding.
Verify each correction with focused cases, then perform one complete selected-contour
coverage stage after the checked packet is integrated. Do not form another SDK/image
or repeat the full stage for each assertion. Reuse read-only analysis while Root
implements; keep extra writers and other contours closed. Projected coverage gains
remain hypotheses until the complete report records them.

Documentation-only follow-ups require their documentation checks, not another
coverage stage. Use the [Cloud reference's bounded evidence reads](../../../../.codex/README.md#bootstrap-and-ownership)
for terminal reporting.

If an expanded composite exceeds its case bound, first separate independent proof
groups into named cases with independent roots and the same existing per-test
bound. Reuse the fixture builder and cleanup owner, never live state between
ordered tests. Retain the original timeout and qualify each new case; splitting
does not permit omitting prerequisite transitions or assertions.

Check reader preconditions before choosing an unchanged-state oracle. Ordinary
Host/Journal readers must still deny a held maintenance fence. Use exact native
row/schema beforeimages within that fenced fixture, and check supported public
behavior after release. An absent Work need not mean a Journal API returns null.
Retain every failed fixture before correcting an invalid test assumption.

A full-database no-write claim requires every persistent table's rows and the
schema. Reuse `tests/helpers/native-database-snapshot.ts` for owned native fixture
handles. Its reader derives tables from the same schema observation, reuses
prepared statements and orders by all columns so exact restoration does not
depend on rowid allocation. A schema change invalidates equality even when a
previously unseen table is empty. Selected-table snapshots establish only their
declared scope. Do not broaden them into a full-database claim.
When production catches observer exceptions, record the observer's actual
inputs, native results and completion flag, then assert outside that catch.
A caught test assertion must not masquerade as the expected policy denial.
For concurrent-drift controls, use an actual supported fixture transition and
record the native snapshot after that transition. A refused reservation must
preserve that new state, including genuine peer admissions; do not delete the
peers to recreate an older world. Distinguish the approval caller's captured
snapshot from the resolver's initial evidence and its later policy reread.
Check the actual intervening reader order before arming an observer, then prove
a fresh request succeeds after the refusal without executing writer argv.

The owner's2026-10-21 amendment retains sequential F/L/S/B work and allows
reviewed objective skips for ordinary progression. The 2026-10-28 blocked-contour
lookahead permits work on the next declared contour, including serial coverage after
its own admission, while retaining the blocked one. Root runs numeric producers serially. Exact F/L/S/B means
every covered count equals its full positive denominator, with complete test
execution, capture, terminal group custody and bound unchanged inputs. Keep
data-only zero denominators under their existing explicit N/A contract. Do not
exclude defensive paths, omit files, reduce scope or weaken assertions to
manufacture a maximum. An undispositioned path stays in the active contour with a
real regression, reviewed behavior-preserving correction or explicit unresolved GAP.

After exact coverage or a complete objective-skip disposition, select the next contour
under ordinary progression. A lookahead does not establish either result. Keep each
contour OPEN for frozen CRAP and mutation; their existing
historical evidence and current gaps remain separate. Do not launch those producers
during this phase. After all contours have compatible coverage evidence and any reviewed objective skips, reuse each
unchanged image/report for frozen correspondence and CRAP, then complete
assertion-confirmed mutation. Revalidate affected inputs before reuse; historical
maxima alone do not establish current coverage. Static checks, frozen budgets, full
closure rules and all numeric timeouts remain unchanged.

#### Objective coverage skips

The owner's2026-10-21 instruction permits skipping paths that cannot objectively
be exercised under the supported contract. Record each skipped counter in WORK
with its bound report/run, Source/test/config identity, function and exact counter
location, the causal prerequisite, independent review and remaining qualification.
Reuse the existing zero-counter map and evidence; do not create another inventory.
Keep unsupported transition requirements separate from platform-specific evidence
that must eventually run on its native target. A search finding no fixture alone
does not establish untestability. Trace the actual producer and preceding guards.
Counter reviews quote the exact mapped expression, not a nearby predicate. An
exact comparison of retained callable bytes and relative counter geometry can
rebind navigation after unrelated Source edits; changed transitive contracts
still require independent review. It cannot promote old counts or qualification.

Root may advance the queue only after all testable paths are checked and every
remaining counter has this disposition. Preserve the raw covered/total values,
denominators and BLOCKED numeric outcome. Label the work as skipped with objective
gaps, never exact100 or numeric PASS. Do not remove guards, exclude files or invent
accepted history to visit a counter. Ordinary FAIL, TIMEOUT, UNKNOWN, an absent
run or temporary resource pressure does not establish objective untestability.
Reopen the skip when the bound contract, producer or native target changes.
This queue exception grants no frozen CC/CRAP waiver or mutation kill evidence.

After each terminal handoff, Root checks the completed preparation directory
for pending data and retained evidence under the
[project preservation rules](../../../../AGENT.sidecar.md#development-policy-and-checks).
Retain pending patches and all local/staged data before any permitted removal; closure of a
worker does not release an immutable measured checkout or its evidence.

Before another complete mutation attempt, reuse the latest closed diagnostic's
baseline, actual attempted count, elapsed time and worker width for planning.
A projection is an estimate, not qualification. Do not divide an already parallel
run's elapsed cost by its worker count again. Keep different Source/tool inputs
separate when comparing serial and parallel runs. Repeat a complete attempt only
for a necessary first full-route qualification, changed inputs or a measured
throughput correction; avoid unchanged full reruns after budget exhaustion.

1. Reuse the existing contour selection, current canonical mutant map and retained
   failures. Map each gap to the supported contract and applicable scenario. Search
   analogous paths inside the contour before choosing the correction.
2. Reproduce a new defect with a focused regression, repair its cause, then run
   static and affected checks. Preserve failed artifacts and exact cleanup custody.
3. Once the correction packet is stable, Root publishes its checked bytes and runs
   exact F/L/S/B coverage. Record its milestone; the blocked-contour lookahead
   does not change acceptance. Keep frozen CRAP outside this coverage cycle.
   Prepare required SDK inputs through their existing owner. Resolve readiness
   from the producer's actual captured input set. A pure gitless contour does not
   require SDK formation solely because compiler metadata includes build tooling.
   Reuse the image's declared SDK dependency and original formation receipt;
   do not import a legacy live-capture prerequisite into that image. Form missing
   or stale selected test inputs once before capture; keep failed setup separate
   from attempted mutants. Formation runs no suites and establishes no Runtime acceptance.
4. After the coverage-first phase, verify compatible frozen correspondence/CRAP
   and run bounded mutation diagnostics for current repair IDs with one shared full
   baseline. Repair survivors and assertion weaknesses; timeout, missing coverage,
   compile/runtime error and UNKNOWN remain distinct failures. After repairs,
   collect the complete compatible per-ID proof before accepting Killed100.
5. Repeat only affected checks after a correction. Regenerate through the existing
   projection owner after each terminal admitted result. Close a contour only with
   exact coverage100, qualified frozen correspondence/CRAP and assertion-confirmed
   Killed100 for the same bound inputs; retain freshness/global-admission limits.
   During coverage first, refill at the exact coverage milestone without claiming
   that this complete-triple closure has occurred.

Archived UNKNOWN operations, fixtures and issued effects are never replayed under
either an old or new ID. Unresolved custody blocks reuse of the affected
resources and successors of those effects. New trusted cooperative runs use the
separate-resource contract in [trusted coverage](#trusted-coverage-and-native-isolation).
This does not ban fresh regression or mutation evidence for repaired Source:
use a newly captured immutable image/run and new fixtures, preserve the original
artifacts and classification, and require observed process-group closure before
resource reuse. Matching semantic mutant identity alone is not operation replay.

For a stateless module whose mutated initialization runs at import time, load a
fresh captured module inside the asserting test body. Our Bun1.4.3 file-URL query
probe reused module identity and initialized outside body ALS; a query suffix is
not fresh-load evidence. Use `createRequire(import.meta.url)`, resolve the exact module, delete only
its cache entry and require it synchronously in the body. Retain the explicit
computed entrypoint, exact Source capture and all cases; qualify snapshot-loader
interception and real generated-mutant activation. Confirm that the module has no
lifetime state or namespace-identity contract before adopting this fixture isolation.
Keep package-root identity checks in their integration owner.
The first registered case need not execute first. For a stateless subject used
across many bodies, reuse one typed test-local forwarder that synchronously loads
the exact subject before each operation; all assertions inspect that operation's
result. A fresh load in only one helper cannot supply activation for another
failing body. Preserve one module instance within an operation and retain native
prototype interception. Qualify this route against the actual generated mutant.
When several test files share that pure utility, keep their typed forwarding
functions in one test helper. Restore the exact prior cache entry in `finally`,
or remove the fresh entry if the cache was originally empty. Check a consuming
file alone as well as the full contour so test-file ordering cannot hide a
missing-cache prerequisite. Keep actual dependency namespace spies on the
canonical utility; changing direct test imports does not replace a stateful caller.
Audit every subject import in the declared contour, including residual dynamic
imports in later bodies and static value imports in property files. For a pure
property subject, load once per body before constructing the unchanged property,
not once per generated input. Keep public-index export inventory and unrelated
dependencies with their existing owners. A passing assertion with zero owned
activation remains UNKNOWN until a fresh native control proves the repair.
Do not use this fixture for a module owning opaque capabilities or lifetime state:
restoring its exact `require.cache` entry does not restore subsequent ESM imports'
identity on the qualified Bun probe. Preserve its canonical owner and leave missing
static-initialization evidence as an explicit GAP until a safe owner is qualified.
A child-only activation still needs qualified child evidence; a parent assertion
or a fresh import alone does not supply that proof.
For a Stryker-instrumented module-level immutable string, the generated image
tracks actual value consumption without reloading the namespace. Babel binding
references identify function-body reads of the exact const; an initial read
preserves temporal-dead-zone behavior, then the selected mutation helper runs
only when the value equals that mutation's replacement. Shadowed bindings,
type-only references and typeof are excluded. Import-time or hook-only hits do
not become body hits. Unsupported initializers retain UNKNOWN rather than a
synthetic activation. The generated image and tracking version remain bound to
the captured tool inputs. Existing assertion, JUnit and child-custody requirements
remain unchanged; the mechanism does not supply a mutation result by itself.
When a stateful subject calls a separately owned stateless utility, an exact
test-local dependency spy may delegate the real observed arguments to a fresh
synchronous utility load within that actual call. Keep the stateful namespace and
opaque capability registry intact. Restore the utility cache and interception
before later persistence/cleanup; compare observed arguments/results with the
real reservation. An original suite pass only qualifies the fixture's ordinary
behavior; actual generated-mutant activation/assertion/custody proof is still
required. Never add a dummy utility call merely to create a hit.

For a private callback supplied to a native API, test the native API's documented
callback contract when public output alone hides a violation. Observe the actual
callback and arguments through a scoped dependency spy, delegate the real native
operation and restore it in finally. For sorting, the
[ECMAScript consistent-comparator contract](https://tc39.es/ecma262/multipage/indexed-collections.html#consistent-comparator)
requires reflexive equality and a consistent total order. Check applicable laws
on observed rows, alongside public result and input-preservation assertions.
Do not copy the implementation, invent callback inputs or export a private helper
solely for a mutation score. Callback-law assertions, public behavior, coverage
and assertion-confirmed mutation remain distinct evidence.

Preparation and review stay within the single active contour selected by the
root sidecar. Root owns integration and the sole numeric producer under existing
resource admission. Keep its captured image immutable; workers may prepare
bounded patches in ordinary isolated directories, without worktrees. After a
terminal attempt, resolve its causal failures before the next changed-input
measurement. A blocked prerequisite remains OPEN and does not authorize another
contour, an unchanged full-suite retry or concurrent coverage shards.

The generated contour JSON/Markdown is the single progress projection. Do not add
a manual percentage ledger or combine diagnostic kills into a passing score.
For data-only Source, retain the producer's exact zero function/branch counters
and represent absent function complexity/entry CRAP as null with an inventory N/A
label. Coverage-first suppresses repeat selection only for the pinned
`bun-fs-safe-attestation` source hash when an accepted report binds the full test
selection, includes `tests/fs-safe-attestation.test.ts`'s zero-function/branch
instrumentation regression, and records positive exact line/statement coverage.
That N/A is selection evidence, never a numeric maximum or complete-triple
closure; the contour remains open for its separate applicability and mutation
evidence. All other zero denominators stay open. This is not a reviewed scoped
CRAP exemption and does not satisfy the unchanged positive-denominator numeric
maximum or complete-triple gates.
Build/install run no test suites. Per-case5s defaults and the existing independent
coverage/mutation envelopes remain unchanged.

Host-state's declared selection includes `tests/stopped-source-capture.test.ts`
alongside `tests/bun/host-state.test.ts`, so its changed capture methods have their
real verifier, receipt and retry assertions in the numeric input set. This is the
complete fixture file, not an unqualified per-test filter. Its existing package
repair-suite owner is unchanged; retain the independent mutation envelope even
when a complete partition schedule cannot finish within it.

### Automatic contour progress document

Repair dispatch follows the root sidecar and the
[contour cycle](#rolling-contour-repair-cycle), including the blocked-contour
lookahead. Root keeps numeric producers serial. Exact coverage
does not close the deferred frozen/mutation work. Workers search analogous defects
within that contour and report shared causes to Root; Root owns shared helpers and
integration. Keep active measurement inputs immutable, including transient edits.
Track each contour through verified repair or an explicit
remaining GAP, without promoting a proposal, timeout, UNKNOWN or static check into
numeric acceptance.

During this coverage phase, select one declared contour per stage through

```sh
bun run test:contour:stage --contour NAME --lane coverage --output /absolute/existing/canonical/output
```

This route executes one declared contour; it does not run frozen or mutation
lanes. Do not use the all-contour campaign's `--all` or `--unclosed` selectors
in this strategy. The one reviewed data-only Source scope uses the separate N/A
rules above; it is never promoted to an exact numeric milestone. Partial,
unbound, failed or historical observations cannot suppress a contour.

The existing commands without `--coverage-only` retain the full three-lane
sequence and same-commit complete-triple `--unclosed` selection. They are reserved
for the later qualification phase. `--help` describes both routes. The runner
requires a clean, immutable Source commit; neither selection nor a same-commit
local proof establishes global or host freshness.

Before SDK preparation or execution-image setup, the stage validates the
existing canonical contour snapshot and any explicit `--snapshot` through the
same bounded reader and strict merger used for publication. An absent canonical
snapshot is allowed; a missing explicit or invalid snapshot fails before the
producer. This early check grants no freshness or numeric admission. Publication
still rereads the snapshots and applies all final binding/custody checks.

Without `--coverage-only`, the campaign runs declared focused coverage and same-run scoped frozen
CRAP per contour, then every selected partition's existing mutation pilot. It
preserves full Source/test selections and the existing evidence owners. Missing
pinned scope reviews remain GAP; failed coverage does not silently skip mutation.
Read-only campaign Git observations disable optional locks while retaining the
clean-commit and worktree checks, so status cannot refresh the index during a
concurrent staged-hook observation.
In that full sequence, if coverage is not completed at its exact maximum, record frozen CRAP
as GAP without launching that producer. Continue independent mutation lanes;
UNKNOWN custody and resource denial fence the affected resources and operations;
the prospective trusted-run rule above governs new, separate test resources.
The outer coverage envelope is330s around its existing300s owner; mutation uses
its independent900s partition/930s outer envelope. Per-test defaults stay5s.
These are separate budgets, not a five-minute allowance for the entire campaign.

The current Linux campaign implementation requires `bwrap` and `tini` on PATH,
or an installed tini path in
`VIDA_QUALITY_TINI`. Each child has a private PID namespace, subreaper and retained
host-backed scratch under `.agent/work/core-runtime-reactivation/campaign-scratch/<run-id>/<stage>/`
with at least2GiB free. This root stays outside `packages/agent` so bundle
fixtures cannot recursively copy their own scratch. Whole-bundle copies also
exclude generated `coverage` output. Capacity denial fences every successor and
records `resource-incomplete`; it is not a test failure or a mutation kill.
For the single-stage owner, `request.json` precedes isolated setup. A native
`CampaignResourceError` before launch retains a separate
`prelaunch-resource-refusal.json` (`VidaContourStagePrelaunchResourceRefusal/v1`).
The existing `--stage-outcome` route binds it to that request and Source commit,
rejects any launch/execution record, and projects `stage-outcome` without metrics.
It records the observed resource path, free bytes (null when unobservable), and
the unchanged 2 GiB floor. It claims no PID, termination, capture or test start.
Receipt/projection failure preserves the resource error and secondary cause.
Such an outcome cannot be relabeled as a metric lane or accepted evidence;
ordinary failed-stage outcomes still require their original terminal custody.
Record the actual filesystem type and available bytes in `launch.json`; the
private `/tmp` bind does not imply tmpfs. `TMPDIR` and `BUN_TMPDIR` both select
that private root. `BUN_INSTALL_CACHE_DIR` selects its fresh writable
`/tmp/bun-install-cache`; do not copy the whole host cache into each stage.
The default keeps new scratch off the shared host `/tmp` capacity. For a qualified
retained host filesystem, explicitly set `VIDA_QUALITY_RETAINED_SCRATCH_ROOT`
to an existing absolute directory outside `packages/agent`. The isolation owner
resolves symlinks, rejects package-contained roots and allocates a unique child;
it retains the same capacity checks and records the actual backing filesystem.
No automatic tmpfs selection or ephemeral mount is performed. An explicitly
selected host tmpfs must retain failed roots after namespace exit; it consumes
host memory and is lost on host reboot/unmount. Keep all fsync calls and do not
claim power-loss durability from functional or process-recovery tests there.
The private `/tmp` bind precedes the exact repository and stage binds, preserving
owned workspace/stage aliases below `/tmp`. Use unique owned stage directories;
do not pass `/tmp` or a filesystem root as a stage. This ordering grants no
broader writable root and changes neither resource guards nor retention.
Do not delete or relocate any prior FAIL/UNKNOWN fixture. Native mutation evidence stays
at its real package `.tmp` path; the campaign does not relocate or rewrite it.
Full captures, boot identity, argv, terminal status, timeout and process-group
custody are retained in `coverage/contour-campaigns/<run-id>/`. Known failures
continue; unobserved process termination fences every successor. An interrupted
campaign is incomplete and never automatically replayed. Execution completion
does not imply gate success or global mutation qualification: each mutation lane
retains its pilot scope and requires assertion-confirmed Killed for every mutant.
Only the final owner publishes the existing contour projection after terminal
producer accounting. The campaign terminal record follows successful projection
publication. A failed interruption receipt emits a structured diagnostic on
inherited stderr and preserves both causes; a failed diagnostic channel remains
an additional error, never successful reporting. Repair agents may prepare disjoint changes in isolated checkouts
while a campaign runs. Root integrates only after the affected producers are
terminal; build/install and hooks do not run the campaign.

`bun run quality:contours` projects existing terminal reports into
`coverage/bun-unified/contours/CONTOUR-STATUS.md` and its JSON snapshot. It runs
no suite, AST inventory, Source hashing, compiler or quality gate. The registry
is shared with the mutation gate in `tooling/mutation-partitions.ts`; do not
maintain a second list. The document is a derived view, not acceptance evidence
or a new planning ledger. WORK remains the decision owner.

The stored `VidaContourProgress/v3` snapshot interns distinct path/SHA256 entries
once and retains each canonical digest-list identity through checked integer
references. All attempts, metadata and proof bindings survive expansion to the
same v1 in-memory model. Readers retain v1/v2 compatibility; publication uses v3.
Reject malformed, duplicated or unused entries, unresolved references, reordered
or duplicate-path lists, and mismatched canonical list digests. Keep the existing
32MiB read/publication limit and JSON-before-Markdown atomic recovery contract.
The publisher flushes each staged file before rename. Windows uses the
completed rename as the publication boundary. Linux also syncs the parent
directory.
Do not use an older controller that cannot read the current stored format.

Root may use `repackContourProgressSnapshot(output)` from the maintained progress
CLI module for representation-only maintenance of an already admitted snapshot.
It validates that snapshot and reuses the same publisher without scanning or
importing observations, producer reports, Source or AST. It admits no new evidence,
establishes no freshness and cannot replace the normal post-producer refresh.
Retain the prior published snapshot and verify all expanded attempts and Markdown
before claiming a lossless repack. Normal publication still imports and checks
pending observations; malformed inputs deny without replacing the prior projection.

The summary separates historical exact F/L/S/B coverage, coverage plus compatible
same-run scoped frozen CRAP, and the complete triple including confirmed mutation.
These counters reuse the imported observations and existing compatibility checks;
they trigger no new scans or runs. Retired and static contours do not enter the
executable denominator. A coverage-only result never implies a CRAP or mutation
PASS, and historical counters do not establish current input freshness.

A scoped frozen CRAP match requires the same coverage run, coverage report
SHA-256 and manifest SHA-256, plus the existing exact input and executed-test
selection. Focused coverage publication reuses the bytes written for the report
digest. Retain historic unbound observations. Re-import the exact coverage run
and scoped CRAP report to recover their bindings. A missing or different digest
keeps the scoped pair and triple open.

When a coverage diagnostic and its compatible scoped CRAP
report are imported together, the projection also compares every current
function identity, complexity, entry coverage and CRAP value. Removed roles
have no current measurement. A mismatch rejects the import before publication
or file-view output. This comparison does not verify the budget or prove
artifact provenance, and it does not revalidate unpaired or historical
observations.

Mutation attempts retain raw runner counters separately from an optional
assertion-confirmed count. Global producer totals apply to a contour only for a
single selected partition with matching denominator. Same-run imports may enrich
a missing confirmed count; contradictory counts fail. Neither enrichment nor a
nonpassing confirmed subtotal admits a closure or changes the producer's result.

Focused coverage and mutation producers automatically write independent,
per-run observations under that ignored directory. Coverage records its final
parent outcome separately, including FAIL/UNKNOWN. A killed parent that cannot
write a terminal receipt remains an artifact gap; never infer PASS from an older
report. One final-check owner runs `quality:contours` after every terminal batch.
Parallel workers never merge a shared snapshot. Build/install and Git hooks do
not run this command. Projection failure reports an output gap and cannot change
the producer's gate result.

Keep the last observation, historical complete closure and current freshness
separate. Four covered/total counters and max CC/function-entry CRAP are measured
values, not global exact/frozen qualification. The separate frozen-crap lane
records the CRAP owner's conservative local receipt, without re-admitting it.
A complete local triple requires that receipt's exact same coverage run,
function denominator and identical Source/test/tool/module closure plus the
compatible assertion-confirmed mutation result. Historical coverage/mutation
pairs remain separately counted. Global gate statuses and current freshness
stay pending; generated scenarios and absent scenario/function/test links gain
no approval from this projection.

A historical local completion requires full declared Source and executed-test
selection, compatible captured Source/test/config/dependency digests, and the
mutation owner's assertion-confirmed result with complete process custody.
Different fingerprint universes are compared by captured per-file bytes, not
aggregate fingerprint equality. An unselected Source can be a focused tool input
and a mutation Source input. Match its digest through the normalized closure.
Failed/partial/UNKNOWN runs retain the prior achieved numbers and exact closure;
never combine individual maxima from different inputs. Missing evidence is
unknown, never zero. No currentness is claimed without the existing owner proof.

Use repeated `--report <JSON>` to import existing producer reports. For a
focused coverage run, `--coverage-run <focused.json>` imports the diagnostic and
its sibling `operation-outcomes/<run-id>.json` together. It requires matching
run, contour and Source/test/tool fingerprints before publication. The concise
CLI result includes F/L/S/B counters, measured CC/function-entry CRAP and the
actual operation status. BLOCKED, FAIL and UNKNOWN remain separate operation
observations; numeric counters never promote them to PASS. This reads retained
reports only and adds no Source/AST/hash scan or test run. Use this option for
new focused-run imports; retain `--report` for other owner-issued artifacts.
The campaign uses that same coverage/outcome pairing and retains each report's
lane when assembling imports. Missing or mismatched outcome bindings fail before
publication; do not downgrade a coverage import to generic `--report`.

Use the maintained single-stage controller from a clean immutable measurement
checkout for rolling contour work:

```sh
bun run test:contour:stage --contour bun-service-operation-custody --lane coverage --output /absolute/canonical/.agent/work/core-runtime-reactivation
bun run test:contour:stage --contour bun-service-operation-custody --lane frozen-crap --coverage-run /absolute/retained/focused-coverage.json --budget-ref <published-reviewed-commit> --output /absolute/canonical/.agent/work/core-runtime-reactivation
bun run test:contour:stage --contour bun-service-operation-custody --lane mutation --isolated-workers --output /absolute/canonical/.agent/work/core-runtime-reactivation
```

Root alone runs this controller and serializes publication. `--output` must be an
existing canonical directory outside the measured checkout; its existing JSON is
merged automatically. Reject missing or non-directory output before SDK readiness
or image formation/reuse. Stage uses the native runner selector to reject invalid
mutation options before reading manifests or snapshots. The runner validates its
own invocation too. Revalidate the canonical directory after asynchronous
preparation and check containment against the measured image, not live Source.
`--snapshot <JSON>` optionally supplies an additional explicit
snapshot. The controller retains launch and terminal process/capture receipts,
checks unchanged boot/commit/clean inputs, then imports the exact structured
producer report location through the existing CLI. Coverage always imports its
paired outcome; native mutation always uses the persisted proof reader. A missing
report or publication error produces a retained error and nonzero command exit.
Before launching coverage, stage records the existing focused-report and
operation-outcome IDs under its image. Before routing a reported location, it
rejects a prior run ID, a path outside that image or an alias, and checks the
report and its digest-bound manifest against the captured Source, tests, tools
and selection. This join is not a replacement for the paired outcome validator
or a claim that process and resource custody are complete.
The frozen stage also imports its input coverage/outcome pair, so an earlier missed
import is repaired idempotently. A publication exception remains unknown/partial
because JSON may already have committed; a subsequent receipt failure preserves
the primary error. Neither case asserts that nothing was written.
Failed coverage retains its actual operation status. Partial/UNKNOWN native
summaries are retained and never imported as a score or closure. Native workers
remain subject to their existing allowlist; the flag grants no admission.
The campaign and stage share one terminal-publication predicate: frozen CRAP,
applicability N/A and mutation require completed producers with complete captures
and observed child/group termination. A report emitted before a failed exit is
not publishable evidence. Coverage's paired operation outcome remains separate.
The native controller uses batches of128 to reduce parent barriers while keeping
the same complete selection, fixed worker limit and900/930-second budgets. This
is an execution setting, not a measured speedup or a new timeout allowance.

Stage stdout contains a compact `VidaContourStageLocation/v1` and terminal
`VidaContourStageOutcome/v1`; full argv/environment remain in `launch.json`.
The terminal record carries retained paths, elapsed time, process/exit/signal/
timeout/spawn result, capture/group closure, boot/commit/clean-input checks and
publication outcome. It reuses the one retained stdout read, including a failed
read, and adds no Source/AST/hash scan. Mutation counters are explicitly
`diagnostic-only`: even all-Killed counters cannot substitute for the existing
native report reader or be routed through ordinary report admission. Missing,
malformed, ambiguous or inconsistent diagnostics never replace the primary
publication error. Read diagnostic artifacts with the shared bounded descriptor
owner; enforce the byte limit while reading, before JSON parsing/allocation can
consume an arbitrarily large file. Preserve existing per-caller limits and the
stricter native proof reader.

For a repair's generated-mutant controls, use the same maintained controller:

```sh
bun run test:contour:stage --contour bun-runtime-initialization --lane mutation --diagnostic-mutant-ids 92,115 --output /absolute/canonical/.agent/work/core-runtime-reactivation
```

ID selection remains serial and mutation-only; it cannot combine with isolated
workers. The native owner validates the IDs and selection bound. A partial
diagnostic keeps its nonzero exit and retained diagnostic counters; it never
publishes a mutation score or a closure. Confirm the intended IDs are assertion-
Killed, then run the full selected universe. This replaces private launcher
copies without adding another test runner or report authority.

For an isolated worker-width pilot, use `--diagnostic-batch-size 16` with the
mutation lane and the requested qualified worker flags. It forwards exactly one
native batch, with the complete baseline/universe still captured and no complete
admission request. The native owner validates the batch bound. Batch and ID
selectors are mutually exclusive; batch diagnostics may use isolation, while ID
selection remains serial. Require actual all-Killed bounded evidence for that
contour and width before launching its complete isolated run. Partial diagnostics
retain their original classification and never publish a score.

Arbitrary private launchers still require an explicit Root import after terminal
custody. Audit a suspected omission against retained report paths and the existing
snapshot; do not rerun tests or rescan Source to repair an import gap.

Inspect file-level measurements and canonical AST function identities with
`bun run quality:contours --file bin/install.ts --coverage-run <diagnostic.json>`.
The read-only view reports the Source, diagnostic and manifest digests and the
recorded operation status. Supply `--report` to include compatible frozen CRAP
and mutation evidence. The contour's existing coverage and input-closure rules
determine which evidence applies.

Focused coverage records test outcomes in the operation receipt. The file view
shows the selected test file SHA-256, the AST call's line, column and UTF-16
offsets, and the terminal JUnit status for each registered case. A
parameterized declaration can have several results. An unrecognized
registration retains its observed status with `site: null`. The function
counters describe the whole selected run.

The focused runner labels recognized registrations before execution and
removes the run label from displayed titles. The projection uses the retained
receipt and matches its manifest and test digests against the diagnostic.
A module-local `const` wrapper that passes its first title parameter unchanged
to Bun binds cases to the wrapper call sites.
Import a failed terminal operation with `--report <operation-outcome.json>`
to read its `test_runs` when it has case results.
When all direct producers are accounted for, the runner retains the exact JUnit
results of completed shards even if another shard timed out. The test file list
covers the retained JUnit reports. The operation keeps its observed failure or
UNKNOWN status and resource disposition. A partial file list fails the exact
test binding of a complete coverage diagnostic.

Focused development launchers retain native JUnit and report actual executed and
skipped case counts with their terminal result. A zero-match/skip-only selection
does not verify a repair. Reuse the existing JUnit reader; this census does not
replace complete contour selection, assertion confirmation or numeric admission.
Version a retained launcher when changing its receipt format, preserving the
original launcher and failed/UNKNOWN artifacts.

For an older mutation summary that omitted executed tests, supply its actual retained
`--selection <partition.inputs.json>` v3 descriptor. It must match the summary's
input/source/test/tool bindings; today's registry alone cannot establish what
an old run executed. `--commit <SHA>` binds explicit imports without a Git scan;
`--at <ISO-time>` records import time, not execution time. Producers leave commit
`not-captured` until an attributable import supplies it. Conflicting results or
known commits for one run are rejected.

Preserve history across hosts with the derived contour snapshot. The historical
pair is available in Git at `ed5062a37953769265f761482f0b83b72d9b8ed5` under
`.agent/work/core-runtime-reactivation/` as `CONTOUR-STATUS.md` and
`CONTOUR-STATUS.json`. Use the matching JSON as `--snapshot <path>` when
recovering that history. Current results require fresh input bindings. After all
Source freezes/checks finish, export the merged snapshot with `--output <directory>`
to that same work directory and commit/push both generated files. Do not edit
measurements manually. Output defaults to ignored coverage storage. File and
directory sync precede successful publication; JSON is the recoverable snapshot
and Markdown can be regenerated after an interrupted write. This filesystem
publication is qualified on the current Linux host; unsupported sync is an output
gap, never a weaker silent durability claim.

These targets and frozen budgets govern development and truthful completion of
its checks. They add no numeric barrier to the minimum native formation and
installation profile or supported developer unblocking. Follow the lifecycle
owner's formation and installation policy: do not run suites or repeat task
checks or reviews solely for delivery or unblocking. Missing measurements remain
pending or GAP; delivery does not turn them into PASS or Runtime acceptance.
Causal functional defects still require correction by their current owner.
Preserve Source rights, CAS, UNKNOWN custody and required artifact integrity.

For the current clean-project qualification task, the user's later explicit
instruction requires all four exact coverage metrics at 100%, 100%
assertion-confirmed Killed mutation qualification, and passing dynamic CRAP
against frozen per-function budgets before the real formed-native Runtime run.
This task-specific sequencing overrides the general minimum delivery profile
above; it does not add suites to build/install. Development fixtures may run to
close the gaps. Root owns final numerical outputs and the subsequent isolated
Runtime phase. The current user instruction authorizes the separate final
mutation qualification; an inventory or partial lineage checkpoint cannot pass it.
Dynamic CRAP uses current complexity and current measured coverage in the formula
below. Its allowances remain frozen; do not reset them from candidate results.

Compute each function's CRAP as `CC^2 * (1 - coverage)^3 + CC`, with coverage
expressed as a ratio. Report complexity, coverage and CRAP separately. At full
coverage CRAP equals cyclomatic complexity, so a universal CRAP ceiling must not
force removal of required behavior or artificial splitting of a cohesive invariant.

Freeze a justified function/risk complexity and CRAP budget in the existing task
plan before implementation. Use the existing verified baseline for modified
functions and a justified reviewed ceiling for new functions. The budget must
retain security, data and lifecycle requirements. Reject deterioration against
that baseline. Never recompute an increased allowance from the candidate itself;
a necessary budget change needs explicit rationale and review in the same work.
Missing baseline, ceiling or review is a GAP, not an unlimited allowance.
CRAP 1/2/3 and cohesive-invariant 4 remain design guidance for simple functions.
Numeric simplicity does not replace behavioral, security or recovery evidence.

The CRAP gate uses the frozen budget plan bound to the reviewed baseline. A
missing baseline or plan is a GAP. The gate must fail closed. Never derive a
budget from candidate results. The Bun Test runner rejects tests that import
Vitest until those tests are migrated.

The baseline coverage report may record less than 100% coverage; its measured
per-function fractions determine the frozen baseline CRAP values. It still
requires a genuine Bun Test run with matching published Source and test
bytes, exact quality-tool inputs, pinned runtime executable digest, manifest,
immutable input snapshot, and complete process receipts and counters. Validate
that provenance through the shared side-effect-free report validator. Current
captured tools remain the sole measurement and admission authority. Under the
user-authorized TEST-013 fixture protocol, the frozen four published tests may
execute their published tools only as sealed, isolated test subjects. Bind the
fixture tree separately from current measurement tools, retain exact published
bytes and selection, and require child command/input/terminal receipts; missing
observation remains a GAP. This exception does not permit historical tools to
produce or admit accepted quality evidence, or any historical operational state
replay. See the baseline fixture protocol in the current CLEAR work directory.
The unfinished b549951 checkpoint has one intrinsic inventory assertion failure.
A typed historical reference may admit its complete measurements only under the
protocol's exact JUnit, expected child-output and terminal predicate. It retains
`suite_passed=false` and `quality_passed=false`; all other failed/unknown runs
deny. Current mode rejects historical-reference metadata. This does not supply
a passing mutation baseline or runtime acceptance, change any original test or
derive candidate budgets. The implementation and genuine admission remain
required; this policy change supplies neither.
The current CRAP consumer may validate retained historical evidence without
executing its runtime. Require exact published-baseline selection/reference,
historical package pin and retained regular runtime bytes matching the report
and manifest. Keep all snapshot, input, process, child, JUnit, terminal and
counter checks. The current producer remains bound to the current pinned Bun.
Original measurement-tool hashes stay bound to their original captured inputs;
they need not equal later consumer bytes. Consumer compatibility requires full
canonical map regeneration matching report and manifest, original process-counter
validation/merging, exhaustive unique function joins and exact frozen baseline
CC, coverage and CRAP equality. Non-current published tooling still matches
b549951. None of this changes frozen budgets or the historical suite failure.
Use the declared original snapshot closure through the existing bounded,
no-follow input reader; never rediscover current tooling paths in that archived
tree or insert replacement tools there.
Bootstrap evidence uses exactly one declared canonical evidence provider
(`tooling/bun-coverage-evidence.ts` or its original `.mjs` counterpart) and its
observed captured digest. Missing or duplicate providers fail closed; current
mode still requires the exact `.ts` path. Other bootstrap paths stay exact.
The CRAP plan's cross-version runtime
reference stays inside the Source repository and rejects symlinked components.
An absent reference retains the strict current-executable hash/pin check, which
can succeed only for an exactly matching runtime. The read-only validator's
direct caller owns its retained artifact path; the CLI owns repository containment.
Outside that bounded fixture role, do not execute baseline tools. Missing genuine report or plan stays
a GAP. The current candidate report must continue to meet exact 100% in every
coverage metric.

The coverage child serves maintained Source, selected tests, helpers and declared
local tooling modules from its sealed per-run snapshot. Each intercepted module
path and digest is listed in the process receipt, and every selected test must
appear there. Generated local modules outside `src`, `bin`, `tests` and `tooling`
may load live bytes; the receipt classifies and hashes those bytes separately.
The runner process itself remains checkout-loaded and fingerprinted. The captured
preload is passed as a Bun CLI option, so test-spawned child processes do not
inherit the coverage preload. The serial focused CLI cases below
add their captured preload explicitly. Installed
npm dependencies, Bun runtime files, non-module filesystem reads, generated
resources and inherited environment are outside byte-snapshot custody. Published
baseline environment and Bun config files are captured and supplied from the
snapshot. This evidence assumes trusted selected tests; it does not authenticate
live Istanbul counters against adversarial in-process test code.

Coverage uses the pinned Istanbul public API with Bun Test. It binds every
maintained TypeScript and CLI source file to the selected test, tool, manifest,
lock, and Bun version inputs. It reports functions, lines, statements, and
branches. The exact coverage gate requires 100% for each metric.

Current instrumentation uses the public Babel/Istanbul `programVisitor` adapter.
Private methods retain their original private syntax and body locations while
receiving ordinary Istanbul function counters; getters/setters, static, async
and generator methods remain in the Babel inventory. Missing or ambiguous
function mapping still denies admission. Do not exclude private methods, infer
function execution from statement counters or replace them with field closures.

### Focused controller CLI counter custody

The following serial v2 focused selections may carry `cli_children`; additional
WorkItem and installer profiles are documented with their own contours:

- `bun-development-controller`, with its one declared Source and test, observes
  one native missing-option `inspect` invocation.
- `bun-cli-public-entrypoints`, with its exact three Sources and five declared
  tests, observes exactly three canonical native invocations: `bin/vida-agent.ts
  --help`, `bin/scope.ts` without arguments and `bin/repair-work-state.ts` without
  arguments. Other children remain ordinary launches without counter admission.
- `bun-cli-toolchain`, with exactly `bin/bun.ts` and its two declared tests,
  observes two exact native scenarios. `bin/bun.ts --version` stdout
  must equal the exact stable pin line from the digest-bound captured
  `.bun-version`; stderr is empty and exit status is0. The second invocation is
  `bin/bun.ts tooling/run-bun-coverage.ts` with a child-only4000ms inherited
  duration and positive expired epoch deadline1. It must exit1 with empty stdout
  and exactly `Execution budget exhausted before child launch.` plus newline.
  The fresh import computes finite ancestor clock policy before the spent
  budget refuses runtime resolution; it never starts a coverage suite.

- `bun-clean-initialization`, with the exact declared Source and test sets from
  `mutation-partitions.ts`, observes two additional real read-only invocations:
  `bin/clean-init.ts --help` and `bin/clean-init.ts` without a mode. Their
  exact help and blocked JSON results, stdout/stderr and exit codes are bound to
  the existing child receipt owner. The three existing asynchronous CLI tests
  retain their own bounded output, timeout and direct-close assertions; these
  synchronous counter observations do not prove those launches or group custody.

- `bun-doc-clear`, with exactly `src/documentation/clear.ts`,
  `src/documentation/policy.ts`, `src/documentation/clear-checkpoint-validator.ts`,
  `bin/documentation-clear.ts`, and the `documentation-clear`,
  `documentation-transition-proof` and `documentation-clear-boundary` tests,
  observes three native `documentation-clear` calls in its dedicated fixture.
  Its fixture root is derived from the run ID. The baseline requires exit0,
  empty stderr and a passing baseline result with its path and digests. The invalid
  mode requires exit1, empty stdout and exactly `documentation CLEAR mode invalid`
  plus newline. Help requires exit0, empty stderr and the exact metadata result
  from the captured help owners. The maintained test verifies the persisted
  baseline and all three native results. All invocations retain their complete argv,
  package cwd and 30000ms timeout; other CLEAR calls remain ordinary children.

- `bun-cli-run`, with exactly `bin/run.ts`, `tests/run-entrypoint.test.ts` and
  `tests/bun-cache-routing.test.ts`, observes exactly three fixed subjects: help,
  `run-admission-prepared` and `run-issue-wave`. Its
  canonical `bin/run.ts --help` invocation requires exit0, empty stderr and the exact schema, help status, run
  command, syntax and complete options from the captured metadata owners.
  Its loaded-input receipt must include `bin/cli-metadata.ts`,
  `bin/run-cli-options.ts` and `bin/cli-command-contracts.ts`, and must not include
  the operation-only `bin/workspace-database-cli.ts`. The existing first genuine
  prepared CAS invocation supplies a one-shot arm for `run-admission-prepared`.
  The collector derives its canonical entry, exact closed argv grammar and fixture
  paths from the actual final native call. It preserves cwd, environment, dynamic
  remaining timeout, SIGKILL and detached execution. The positive safe timeout
  stays at or below60000ms; its pinned budget/deadline must match the child receipt.
  This role requires complete raw capture, actual owned-group `gone`, and loaded
  workspace-database/local-work-admission modules. Windows remains unqualified.
  Bounded before/after snapshots bind six unique in-root, single-link regular files
  to complete child-read evidence for config, initialization, intake, scope,
  acceptance and selected Source. The observer supports complete `readSync`
  streams, whole-file `readFileSync` results, and bounded descriptor-reader
  results by canonical path or observed descriptor. The bounded
  `@openclaw/fs-safe` reader result is retained only when the returned bytes
  equal the stable single-link descriptor and path identity at the observed
  size; its evidence records `complete_result:true` and `eof:false`, without
  inventing a zero-byte syscall. On Linux, the descriptor-relative
  `/proc/self/fd/<dirfd>/<basename>`
  form is accepted only with `O_NOFOLLOW` and a directory fd whose canonical
  path is the prepared file's parent; other path aliases remain incomplete.
  It ignores unrelated opens and retains exact returned bytes, preserves Buffer
  or UTF-8 return values even when evidence is incomplete, and marks unsupported
  options or identity changes incomplete. Retained payloads bind read order,
  fd/path/role, requested/effective position and byte count within4MiB/4096operations.
  Equal path/Buffer payloads share storage; every actual operation remains recorded.
  Opens with no observed reads do not prove consumption. Snapshot or post-return
  evidence failures propagate through the existing UNKNOWN retention owner before
  fixture cleanup; native command outcome remains separate from boundary UNKNOWN.
  The genuine CLI assertions retain behavior authority. These receipts grant
  counters only. `run-issue-wave` requires the independently admitted prepared
  observation, matching prepared ancestry and issue targets, bounded native
  capture and owned-group closure. Its child-read evidence binds runtime config,
  initialization, intake and selected Source; scope and acceptance are checked
  against the prepared binding. No private package alias or other run child gains
  admission.

Each help/missing-option/toolchain case preserves its original flags, cwd,
environment and4000ms child bound. The prepared run subject preserves its actual
bounded call as specified above.
The preload explicitly loads the captured preload for that child and reuses the
existing instrumented artifact. No additional AST/inventory pass or build is
part of this attribution. Partial or foreign Source/test selections are denied.

`coverage-cli-child.ts` binds an exclusive launch ID, parent/native child PIDs,
original/effective argv, captured entry/preload, manifest, runtime and input
fingerprints. Direct CLI environment hashing binds every string entry exactly;
it does not substitute Bun Test defaults for absent NODE_ENV or TZ. A serial
runner must match its manifest environment fingerprint. An observed CLI child
must instead validate its exact final environment, including launch metadata,
against its own current run-bound launch; malformed or foreign launch evidence
is refused. Capture uses
native Buffer output, preserves the original stdout/stderr bytes and terminal
sidecar before receipt admission, and returns the originally requested UTF-8
strings to the test. Launch errors, signal/timeout, unavailable capture or absent
receipts retain their evidence and cannot contribute counters.

Each declared subject must appear once with a distinct launch ID and a sparse
counter map of its assigned Source. Identity includes the fixed subject role,
exact source and canonical argv. The toolchain, run and CLEAR scenarios reuse
their respective Source. Missing, duplicate and foreign scenarios deny admission.
The clock witness requires an exact copy of parent
environment with only its two fixed clock replacements; all other subjects keep
their existing environment. Child startup verifies the bound clock values.
The controller's expected child exit1 is a tested blocked envelope, admitted only
with empty stdout and exact decoded stderr. The public help case requires exit0,
empty stderr and a `VidaAgentCommandResult/v1` help result with nonempty commands;
its parent test asserts the complete canonical help contract. Scope and repair
require exit1, empty stdout and their exact missing-option blocked envelopes;
scope usage comes from the captured command-declaration tool input. All require a
passing parent suite and complete native capture. The separate non-test receipt
claims no assigned-test load. The parent
still proves every selected test loaded from its snapshot. Validate the child's
loaded inputs, bounded no-follow proof files and unique sparse Source map before
the existing canonical geometry/counter validator and merge. Full/published and
v3 shard receipts cannot carry this extension. It grants neither parallel
activation nor mutation kills, and changes no denominator or numeric gate.

Use deterministic seeds. Record platform skips as GAPs. A descriptor simulation does not qualify a native OS target. Do not create a benchmark, ROI or token-accounting lane to score a correction.
