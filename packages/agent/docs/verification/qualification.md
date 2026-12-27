# Coverage and mutation evidence

[Testing policy](../../TESTING.md) · Required only for the affected scope.

### Per-test mutant coverage capture

`bun run mutation:map` captures the current global Source/partition index without
running tests or generating mutants. Before fingerprinting, it verifies the SDK
test inputs in `dist` and prepares missing or stale outputs from the captured
sources. No separate package build is needed. Plain `--inventory` skips SDK
preparation. The map's `MutationMapInventory/v1` output binds
the exclusive `global-mutant-map.json` artifact and all current input hashes.
An inventory has zero generated universes, not zero mutants: pending, omitted
and unobserved assignments keep `mutant_count:null`. The index includes every
maintained mutation Source and all platform assignments.

Every runnable contour uses the public `vida-mutant-map` Stryker reporter. The
reporter writes a bounded exclusive `*.map-plan.json` synchronously from
`onMutationTestingPlanReady`, before mutant execution, then an append-only engine
event journal and terminal digest record. A timeout retains the whole generated
plan and its partial journal; neither supplies assertion-confirmed results.
Plan API positions start at0; engine event/report schema positions start at1.
One canonical owner normalizes both to one-based start-inclusive/end-exclusive
ranges. Identity binds captured Source digest/path, range, mutator and replacement;
local Stryker IDs may renumber and are never global identities. Canonical metadata
uses the existing sorted JSON contract; input fingerprint serialization is unchanged.

The parent reconciles unique plan identities, the already-parsed engine report,
journal IDs/statuses, terminal artifact digests and original dry-run binding.
Reporter callbacks can fail without failing Stryker, so absent/invalid map evidence
makes parent qualification UNKNOWN. Engine Killed remains unconfirmed until the
existing JUnit/body assertion and process-custody owner confirms it. Linux and
Windows results stay separate. The final quality owner requires the bound current
global map and its exact Source domain; a local pilot cannot qualify it globally.
Function/scenario associations without a current shared inventory stay explicit
gaps; no extra Source parse, scan or hash pass is added for this projection.

`planMutationBatches` in the existing mutation-map owner prepares planning-only
ID batches from one validated complete canonical universe. It emits aligned
canonical identities and local activation IDs with a supplied count limit.
The universe digest streams sorted identity/local-ID pairs and the parent input
binding; renumbering revokes that activation plan without changing canonical
mutant identity. Large maps do not widen the public canonical JSON budget.
Do not regenerate each batch through ranges or excluded mutator families:
Core10's CallExpression filtering depends on other generated mutations, and the
native instrumenter pilot demonstrated foreign mutants from that approach.
The helper launches no tests, changes no runner selection and admits no score.
Activation requires one current complete generated/instrumented image, its bound
bytes and local-ID correspondence, exact child membership, exhaustive/disjoint
parent reconciliation, full unchanged test argv and existing assertion/custody
receipts. Public instrumenter static API observations do not qualify Bun execution.
A retained timeout map can inform static planning research only; it cannot qualify
a current batch or restore an interrupted attempt. Missing children or any drift
remain GAP/UNKNOWN. The900s partition and independent per-case limits are unchanged.

The Linux-only diagnostic `bun run mutation:batch:pilot --contour <exact-name>
--batch-size 8 --max-batches 1` uses one complete public Stryker instrumenter
generation and the existing Bun command runner/receipt classifier. It supports
declared main/Bun contours, default16IDs and1batch, bounded1..128 for each option;
`--help` describes the options. It does not accept a caller-supplied test list.
Use the existing owned PID1/isolation and SDK-readiness ingress before invocation.
The package/root input capture is shared, the instrumented image is created once,
and execution is serial in a private sandbox with read-only Source/test/tool files
and private writable scratch. The full declared test argv runs for each ID.
The internal `nativeMutationMechanicsWorkerCommand` constructor qualifies inert
max-two worker mechanics separately from the default serial command builder.
The explicit diagnostic route below reuses it; default execution and score
admission remain unchanged. Focused controls launch simultaneous
workers under temporary and shared-memory roots and verify input/sibling write
denial, private output/temp/cache, distinct PID namespaces, actual SIGTERM,
timeout with a held healthy sibling, no-PID UNKNOWN and an armed detached child.
Host Tini `-s` reaps outside bwrap; `--unshare-pid --as-pid-1` makes inner Tini
namespace PID1. All output/scratch directories, including `sandbox/.tmp` as a
mount destination, must already be canonical real directories before launch.
The descendant control observes native init/start identity and the actual child
through `/proc/<init>/root/proc/<child>`, then init death and group closure; it
does not infer cleanup from missing markers or scan unrelated host processes.
Expected timeout/signal/no-PID fixtures retain raw execution results even when
their parent assertions pass. These controls do not qualify real-test resources,
pool scheduling or parallel admission. Keep the default serial and qualify the
[parallel resource/PID/custody contract](isolation.md#parallel-testing-current-status-and-required-contract)
before real suite concurrency. A fresh `/proc` mount does not create a private
PID namespace. Each worker needs qualified PID1/subreaper stop/drain ownership;
separate temporary names alone do not establish resource independence. Share
only read-only captured image/dependencies/descriptor inputs; separate each
producer's output, context, logs/events/JUnit, `/tmp`, `.tmp` and transpiler cache.
Parent alone writes batch/terminal summaries. Require denied sibling/input
writes, unchanged shared bytes, deterministic input-order reporting, exact/below
allowance controls and UNKNOWN stopping new launches while accounting for all
already-launched siblings. Keep signals/timeouts as their actual failed outcomes;
unobserved termination, async no-PID ambiguity and live effects remain UNKNOWN.
No complete parallel score is admitted before qualification; two workers do not
by themselves prove the900s budget.

The separate `collectIsolatedNativeMutationBatch` scheduler is used only by the
explicit diagnostic pilot; it does not replace the default serial collector. It snapshots unique paired
IDs, limits in-flight invocations to two, and uses the caller's one shared
remaining-budget provider. Exact minimum allowance is allowed; a nonnegative
allowance below it leaves that ID unattempted. Invalid or thrown allowance values
retain a failure, not a fabricated timeout. UNKNOWN, resource denial, invoke
failure or synchronous progress-publication failure stops new assignments while
both already-started invocations drain. The invocation promise must mean terminal
custody, not merely child launch. Final rows and multiple failure/resource entries
retain input order; thrown undefined remains a recorded cause. Synchronous
progress publishes only the contiguous observed prefix; a non-row gap stops that
publication while later real sibling rows remain in the returned diagnostic.
This diagnostic result is not a native mutation proof schema. Real integration
still needs captured-input/private-output binding and qualified worker resources.

`--isolated-workers` opts into a bounded real-runner diagnostic for
`bun-project-upgrade-existing-storage-image`, `bun-fs-safe-attestation`,
`main-envelopes`, `bun-service-operation-custody` or
`bun-runtime-initialization`. Storage admission additionally permits a candidate
two-worker pool; an explicit four-worker request is rejected before generation.
Its static review and real ID0 consumption proof are preparation. First qualify
one16-mutant diagnostic with the full28-case baseline, complete private-output
and child custody, all assertion-confirmed kills and no UNKNOWN/resource block;
then request the full current universe under the same two-worker bound. A static
review or partial diagnostic is never a complete score.
Runtime initialization runs its full declared
test file in each invocation. Its first complete pilot follows the existing
private temp/output/SQLite and nested-process mechanics controls, a passing
21-case baseline with both racer children drained, and the closed64-mutant
isolated diagnostic recorded in WORK. The diagnostic itself is not a score or
evidence that four racer children ran concurrently.
The reviewed selections also permit `--admit-complete` through the same
selector; no separate duplicate complete-eligibility list is maintained. Each
still requires the full current universe and unchanged native proof gates.
Envelope eligibility follows a fresh closed64-mutant all-Killed diagnostic with
its48-case baseline, existing private context/output and runner custody controls.
Its720unattempted rows remain unqualified; full784 must independently pass.
Image eligibility follows the closed
four-mutant, fixed-two diagnostic with its full80-case baseline and the existing
private temp/output/SQLite and worker-custody controls recorded in WORK. Those
four results remain non-score evidence: the complete current527-mutant universe
must independently pass the unchanged native proof gates.
Custody's first
complete pilot follows actual private-database resource controls, fresh SQL/table
activation controls and a closed64-mutant isolated diagnostic. Admission still
requires the complete current universe and unchanged persisted-proof reader;
this permission alone establishes no passing score or global qualification. None permits
per-test capture or ID selectors. Start diagnostic work with `--batch-size 2
--max-batches 1`; it preserves the full declared test argv, one input capture,
one generated image and the existing900s partition deadline. Baseline runs first;
at most two mutants are then in flight. The copied parent environment is frozen
before launch; worker-private scratch overrides and mutant ID are explicit.
Isolated workers set `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0`: their single-invocation
cache would otherwise retain duplicate compiled output on the bounded filesystem.
Native controls compile an entrypoint above Bun's cache threshold while preserving
the full isolation/custody checks. The serial cache policy is unchanged. Bun's
[runtime cache documentation](https://bun.com/docs/runtime/environment-variables#runtime-transpiler-caching)
identifies `.pile` output as disposable; cleanup may remove only that derived cache,
preserving fixtures, databases, Source, raw reports/receipts and outcome classes.
This bounded route does not activate broader parallel mutation or global qualification.

`--isolated-workers --workers 4` is an explicit bounded throughput option for the
same admitted contour allowlist; omission retains the two-worker default and
ordinary execution remains serial. Other counts and serial use are rejected.
It changes neither the full selected test argv nor the single baseline/image,
900/930s budgets, per-case limits, assertion evidence or complete-universe gates.
UNKNOWN, resource denial, callback failure or insufficient remaining allowance
stops new assignment and drains every in-flight sibling. Publication retains
canonical input order and actual observations; later unassigned IDs stay unattempted.
The terminal summary records the selected maximum, never a guessed concurrency.
Qualify real four-process namespaces, immutable shared input/descriptor, private
scratch/output, disabled caches and full group closure on the target storage.
Then run a bounded generated-image diagnostic on each selected contour before
requesting complete four-worker admission. A diagnostic is not a score or a union
with old runs. Do not increase deadlines or change the default based on it.

The report overlay binds each private output at the original logical operation
directory, then rebinds the shared sandbox and descriptor read-only, followed by
private scratch. Actual temp/shm controls establish host bind-source visibility
through that overlay, unchanged inputs and disjoint outputs. Require canonical
existing mirrored sandbox/descriptor destinations; deny linked descriptors.
No copied Source tree or rewritten receipt identity supplies path eligibility.

`publishNativeMutationOutput` requires observed owned-group termination, complete
valid native captures and exit0 for baseline or exit0/1 for mutants. A surviving
mutant's exit0 is preserved. This is custody eligibility, not assertion evidence.
Before any canonical write, capture all five raw runner roles and the complete
adapter tree, including generated assertion modules and configured context.
Individual files retain the4MiB reader bound; a worker publication is bounded by
32MiB aggregate,4096adapter entries, depth8 and1024-character relative paths.
Accept canonical directories and regular single-link files only, and preflight
all destination collisions. Parent alone creates directories/files exclusively,
preserving raw bytes and sync operations. Uncertain native custody leaves private
outputs unpublished; partial publication failures retain both roots and deny
confirmation. Closed raw diagnostics can still fail the unchanged runner
confirmer; copied files alone never mean Killed. The persisted proof reader and
flat-basename guards are unchanged. Complete admission for each reviewed contour retains
the existing exhaustive-plan, all-Killed and freshness gates and emits the same
context-bearing proof. Verify that actual retained closure through the unchanged
reader, separately from synthetic controls. This does not resolve its zero-callable
CRAP applicability GAP or qualify broader parallel execution.
The retained fs-safe proof parity result and its memory-only report/selection
rejection controls are recorded in WORK. They preserve the actual artifact roots
and hashes; no producer rerun or artifact rewrite is needed to test the reader.
Envelope diagnostics retain deterministic fuzz settings, fresh configured context
and serial child-local spies. Custody diagnostics retain unique private SQLite
fixture roots and canonical lifetime module state; they do not qualify the open
import-time SQL activation class. WORK owns the exact reviewed resource findings.

The explicit `--capture-per-test-diagnostic` mode runs only the complete native
baseline and binds existing diagnostic-v2 capture through its input fingerprint,
descriptor and receipt owner. It executes no mutants, rejects complete admission
and mutant-ID selectors, and retains a nonzero diagnostic exit for the unattempted
universe. Captured baseline names include file tokens; they must not be compared
directly to capture-free mutant names as if those were an identical outcome census.
Independent registration, full baseline/canonical joins and any filtered-runner
controls remain unqualified. Defaults retain the existing full argv and no capture.
One900s partition deadline covers capture, generation, baseline and every selected
batch; command/case limits remain with their existing owners. Do not reset this
deadline between batches: the campaign's930s outer envelope must leave time for
terminal bookkeeping instead of interrupting a newly renewed batch. Batch elapsed
times remain separate observations. Storage admission reuses the unchanged2GiB
campaign owner. Use the existing integer execution-budget owner rather than
subtracting floating clock values at launch. Nested bwrap includes fresh `/dev` and `/proc` mounts:
binding `/` alone denies `/dev/null` and prevents Bun's own child spawn. Mount
private `/tmp`, then bind the qualified repository root read-only, then the
owned operation directory writable, followed by the sandbox's final read-only
and writable-scratch bindings. Pass the same repository root used for parent
capture verification explicitly. A dependency-only bind cannot expose captured
`_repository/*` inputs through a nested `/dev` reset. The repository bind must
follow `/tmp` to retain its read-only boundary, while the nested operation bind
must follow that parent to retain writable output. The real inert controls use
both temporary and shared-memory parent roots, exercise context/dependency reads,
nested Bun imports/spawn, denied Source/dependency/context writes, unchanged bytes
and allowed owned-operation/private-scratch writes; option-string inspection
alone does not qualify it. Parent snapshot and descriptor validation stay intact.
Native receipts still require exact baseline census, process/output closure,
input/executable/image bindings and body assertion proof. Errors, timeouts and
unattempted IDs remain separate. Its generated universe, image and diagnostic
batch summaries are retained under one new `.tmp/mutation-batch-*` operation.
Native mutant confirmation also requires an actual selected-branch hit. The
preload initializes the locked instrumenter's `__stryker__.hitCount` before
Source imports. A failing body records its optional exact-key `activation`
object (`mutant_id`, `hit_count`) in the existing digest-bound body event.
Observe it synchronously before rethrow; `--bail=1` cannot depend on afterAll.
The native parent requires a matching ID and positive count on an assertion-caused
body, rejects every foreign observation and rejects baseline observations. An
absent or zero-hit observation cannot confirm Killed. Activation alone never
establishes an assertion. The ordinary Stryker confirmation route retains its
existing contract; historical receipts do not acquire activation evidence.
The instrumenter's process counter is distinct from that failed body's count.
The shared ALS context attributes actual counter increments only to its active
body, preserving Stryker's process total and hit limit. Load that context before
Source imports in every native mode. Hooks execute outside body context; settled
sync/async bodies and return-classification failures are deactivated. Hits from
imports, hooks, earlier passing bodies or their late tasks cannot qualify another
body's assertion. Actual generated-image controls cover those denials alongside
sync/awaited positive and foreign-ID controls. The direct installer CLI asserts
one terminal child at a time through the mutation adapter. Its pinned preload
writes the selected mutant's actual hit count to a dedicated inherited
descriptor. The adapter verifies launch token, parent and child PIDs, terminal
status and selected ID before attributing hits to the assertion that fails on
that result. Passing assertions, unobserved launches and unrelated failures
supply no child activation. The stdout, stderr and existing receipt format
are preserved.
The real generated-image control pairs an active BooleanLiteral branch with an
inactive foreign-ID assertion failure. This cooperative in-process observation
is not protection against hostile code rewriting the public counter. It qualifies
the activation seam only; a fresh native receipt pilot and complete-universe
parent admission remain distinct requirements. The native universe contains all
mutants from the captured public instrumenter call, with explicit empty exclusions
and ignorers and null parser plugins, not fabricated Stryker engine dispositions.
V2 batch/terminal diagnostics retain a structured storage denial and completed
observations. A storage denial before a launch leaves that ID unattempted; it
does not create an UNKNOWN or Killed observation. Parent input/image/executable
readback still runs before the resource-incomplete terminal summary. Other
interruptions retain partial rows with `interrupted: true`; record failures keep
the primary cause through the shared cleanup accumulator. Neither an interrupted
record nor live progress establishes complete parent qualification. Preserve old
incomplete artifacts; do not reconstruct them as newly admitted results.
Live progress carries cumulative status totals across batches. Read those totals;
`completed` counts observations within one batch and does not mean Killed.
Progress remains explicitly unadmitted until the complete parent readback.
No old operation is resumed. These schemas are deliberately not contour-progress
admission: until the complete execution/custody pilot and parent join qualify,
the ordinary mutation gate and global quality command remain unchanged.

`--admit-complete` opts into a separate complete-partition candidate proof. Stage and
campaign use `--max-batches plan` to select every batch in the generated plan.
Only complete admission accepts `plan`. A numeric limit (1–128, default 1)
must cover the whole plan for complete admission before baseline tests launch.
The batch size stays bounded at 128 and the partition deadline is shared. The parent joins exact universe/plan/result pairs, every batch index,
the complete passing baseline census, selected-branch hits, and both inner runner
and outer launcher receipts. It preserves generated-image, descriptor and batch
artifact references plus the existing input/image/executable readbacks. Missing,
duplicate, foreign, partial, survived, UNKNOWN or resource-blocked observations
produce no passing candidate. The metadata universe digest has one shared owner;
this join adds no Source scan or test suite.

For a fresh repair diagnostic, `--diagnostic-mutant-id <local or canonical ID>`
requires `--batch-size 1 --max-batches 1` and rejects `--admit-complete`. Resolve
the ID against the current complete generated plan; local IDs can change with
Source. A canonical identity includes the Source hash and exact mutation tuple.
An identity computed from retained metadata and changed Source is only a lookup
request until this resolution succeeds, never a new mutation observation.
The producer keeps the complete universe/plan and original batch index, rejects
an absent ID before baseline execution, and runs the full passing baseline and
the full unfiltered selected tests for that mutant. Other rows remain unattempted.
The terminal summary records its diagnostic selection; it supplies no candidate
partition proof, contour score or global qualification. All activation, assertion,
input/image/executable readbacks, custody and time limits remain in force.

For several known repairs, use the mutually exclusive
`--diagnostic-mutant-ids <ID,ID,...>` with the same singleton bounds. Supply
1 through 32 unique nonempty local or canonical IDs, each at most 200 characters.
All IDs must resolve before the baseline starts. Multiple aliases for the same
mutant and tokens matching distinct mutants are rejected. This reuses the
producer's full plan without a separate image-generation pass to discover local
IDs. The producer runs the full baseline once,
then only those original plan indices in plan order under one shared partition
budget; intervening mutants remain unattempted. The complete universe and plan
are unchanged. The diagnostic summary lists the selected ID/index pairs and
still grants no partition proof or combined contour score. Prefer this path to
repeating baseline, input capture and image generation for each known repair.

The in-memory `NativeMutationPartitionProof/v1` join remains the semantic owner.
The producer writes `NativeMutationPartitionProof/v2` with one referenced
`NativeMutationValidationContext/v1`, after the existing parent input and
executable readbacks succeed. It records the invocation executable, actual
before/after parent identities, captured hook-file selection and complete
global Source digest rows from `inputs.sources`, distinct from the partition
subset. Those observations are reused once, without another Source/AST/hash
pass or a copy in each mutant receipt. Descriptor v3 and runner receipts keep
their existing contracts. Historical v1 proofs do not acquire this context.

`CandidateNativeMutationReport/v1` keeps its opaque proof artifact reference
and `native-instrumenter-batches/v1` provenance. Proof and report remain
partition-local with `full_qualification:false`, without synthetic Stryker
statuses or events. Require a complete context-bearing producer pilot; keep its
terminal evidence in WORK. The offline
`readNativeMutationPartitionProof` owner in `tooling/native-mutation-proof-reader.ts`
dispatches on the context-bearing proof and verifies the descriptor, generated
universe/plan, complete baseline and every runner/launcher/JUnit/body/output
artifact through the unchanged semantic join. It reuses the shared bounded
file reader, reads sequentially and caps aggregate retained bytes at128MiB;
overflow is an incomplete-evidence GAP. Captured absolute invocation spelling
can differ from the recorded physical executable path. Bind both through the
captured command and identity, without current-host realpath or executable
hashing. Captured global test-selection metadata is not fresh global inventory.

The reader is separately checked with synthetic controls and a complete retained
context-bearing producer closure. It launches no tests, regenerates no Source
inventory and grants no freshness or Runtime authority. Its returned canonical
proof stays partition-local with `full_qualification:false`. The contour CLI's
explicit `--native-report` route calls that reader before projecting a separate
`native-mutation` lane. It retains proof/context references, universe and binding
fingerprints alongside the existing exact Source/test/tool closure. Ordinary
`--report` still rejects raw native candidates. Matching coverage and frozen
CRAP can form historical local pairs/triples only through the existing exact
closure checks. Global/current qualification and final-quality native admission
remain pending; offline readback alone does not activate those boundaries.
Historical v1 proofs stay historical, and old diagnostic operations stay diagnostic.

Mutation artifact byte reads share `tooling/mutation-artifact-reader.ts` rather
than importing the gate's orchestration. Its default4MiB evidence and explicit
32MiB report bounds retain basename, regular-file, single-link and opened-file
identity checks. Read and close failures retain their original ordered causes,
including rejected undefined. Reuse this boundary for persisted-proof readers;
matching artifact hashes alone do not replace observed runner/assertion custody
or activate a new numeric admission route.

The full Stryker gate's parent receipt validation reuses one partition-local execution observation and
lifecycle-hook analysis of the already captured immutable test/import bytes.
Each receipt still binds its exact command, tests, sources, tools, JUnit, context
and assertion evidence. Full executable observations bracket all parent joins;
an after-check failure or any byte/file-identity drift revokes the partition's
confirmations to UNKNOWN. Worker before/after full executable hashes are unchanged.
No process-global or stat-only cache is admitted. The summary's aggregate
`receipt_validation_timing` separates measured identity/lifecycle cost and counts
from a reduction in repeated operations; only a real contour run proves timing.
That field belongs to `mutation-gate.ts`; do not assume the native batch pilot
emits it or infer its per-phase cost from another producer's summary.

Executable hashing uses a bounded 1 MiB read buffer, hashes only observed bytes,
and continues across legal short reads to the expected size. Keep the early-EOF
denial, same opened handle, and before/after device, inode, size, mtime and ctime
checks. This reduces read-loop operations; it neither caches a digest nor skips
a fresh full hash at any boundary. The identity regression crosses 4 MiB plus a
distinct tail and checks the independent full digest and exact byte count.

The native pilot confines Bun's derived runtime transpiler cache to a fresh0700
subdirectory of its private operation directory. Runner/test children reuse it
only within that operation; it is outside Source and is never copied across runs.
Explicit `BUN_RUNTIME_TRANSPILER_CACHE_PATH=''` or `'0'` still disables caching.
Other inherited paths are replaced by the operation-owned path, which the existing
sandbox can write. This caches compiled bytes, never test execution or admission
evidence: input/executable readbacks, full selected tests, activation, assertions,
JUnit and custody checks all remain required. Qualify the actual generated-image
run before claiming any timing improvement.

The coverage-input helper loads its synchronous instrumentation owner only when
instrumentSource is called. Its literal require edge remains in the captured
module closure and fingerprints; it must not add Babel/Istanbul startup to
workers that only validate inputs. Keep the complete instrumentation/map tests
and lazy-edge invalidation check. Import-only benchmarks qualify startup cost
only; they do not establish a complete mutation campaign speedup.

The shared mutation preload accepts diagnostic `AGENT_MUTATION_PER_TEST_CAPTURE=1`
and writes `per-test-coverage.json` exclusively inside its invocation-owned
adapter directory. `MutationPerTestCapture/v2` records file/body registrations,
describe ancestry, stable hook registrations, body and hook invocations
(including pending work and durations), and the public
Stryker `static`/`perTest` counters. `coverage_observed=false` distinguishes an
absent runtime map from an observed empty map. This producer has no Killed or
filtered-run admission authority; the ordinary command runner clears inherited
opt-in. It does not change the active Stryker runner/configuration.

The instrumenter's `currentTestId` getter reads the shared AsyncLocalStorage
body identity, keeping concurrent bodies distinct. Settled detached tasks and
all lifecycle hooks are attributed statically. Static coverage may require the
full test set; never discard it to improve timing. The preload's global
`afterAll` finalizes after file-local hooks, following the existing Bun coverage
owner; Bun test does not invoke process exit listeners.

Plain synchronous describe callbacks record copied parent-ID paths for bodies
and hooks. Hook registration IDs are separate from invocation IDs, so repeated
beforeEach/afterEach invocations resolve to their declaring scope. Filtered
siblings remain registered without implying their hooks ran. Static coverage
stays aggregate; scope metadata does not attribute mutant hits to individual
hooks. Async describe, describe.each and describe modifiers are unsupported in
opt-in capture; ordinary non-capture execution remains unchanged. Unsupported
registration latches invalidity and prevents final artifact publication even
when caller code catches the error. Historical v1 artifacts lack scoped evidence
and must not be promoted to v2 or filtered-run qualification.

File/body tokens preserve the existing assertion marker. Bun includes filtered
registrations as skipped JUnit cases, so executed-body count and JUnit case count
are different. Opt-in capture rejects callback-less test registrations, including
todo and skip, instead of silently omitting a planned case. Ordinary execution
without capture retains Bun's behavior. Callback-backed skipped cases remain
registered and uninvoked; boolean conditional-modifier setup is not a registration.
A collection failure may produce no JUnit or only partial diagnostic artifacts;
it remains UNKNOWN, never an assertion-confirmed kill or complete body set.
Before a real filtered runner uses the capture, its parent must
bind the full original selection, canonical current mutant universe, exact
planned body set, registered/finished bodies, required scoped lifecycle and
JUnit outcomes. Missing/pending/foreign/malformed evidence remains UNKNOWN;
assertion attribution remains with the existing body-event classifier. A capture
file or a successful producer control does not establish a mutation score.

`mutation-per-test-evidence.ts` provides a passing-baseline consistency join.
It validates v2 with Ajv, compares the independently supplied declaration plan,
uses the existing JUnit traversal's optional case observer, and reconciles exact
body/file tokens, skipped cases, settled invocations and scoped hook counts.
Scope counts are accumulated once per executed ancestry, without a hook/body
Cartesian scan. Static and per-body counters must match the bound public dry-run
map and resolve through the already-validated canonical local-ID universe;
uncovered canonical IDs remain explicit gaps, never Killed. Observed-empty maps
are permitted; absent coverage is not.

The caller owns immutable artifact/receipt custody, the independent declaration
plan and the complete canonical map for the same current binding. Pass the
partition's original selected execution files, never the observed subset; retain
the separate full captured test-selection fingerprint. These trusted parent
inputs cannot be derived from the capture being checked. The join returns
diagnostic-only with origin_qualified=false and filtered_runner_qualified=false.
It does not authenticate those caller inputs or activate a runner. The current
all-tests command runner lacks the required public per-body file/name mapping;
that path remains unsupported by this diagnostic, with full-selection fallback.

`readMutationPerTestCapture` decodes producer bytes with that same v2 schema
before a parent reads registration or runtime fields. It preserves
coverage_observed=false for registration planning; the passing-baseline join
still refuses it. A separate Bun registration-only probe can use an impossible
name pattern and `--pass-with-no-tests`, only in that planning invocation.
Require a nonempty complete registration/JUnit set, all cases skipped and zero
body/hook invocations. That flag must never turn an empty baseline or mutant
selection into success. Runtime planning is distinct from the static inventory
and cannot by itself authenticate immutable origin or qualify filtering.

The explicit `--pilot-per-test-capture <exact-partition>` route requests v2
baseline capture for one complete declared mutation partition. It binds diagnostic-v2
into the existing input fingerprint, descriptor and parent environment. Ordinary
commands omit the mode and scrub both inherited capture variables. The child
enables capture only for the null-mutant baseline after descriptor admission;
selected test argv stays full. Mutants keep fail-fast execution without capture,
and unexpected mutant capture metadata denies. The parent derives the fixed
baseline artifact below the expected JUnit adapter directory,
reads it once with the existing bounded evidence reader, strictly decodes those
same bytes, and matches their byte count and digest against the runner receipt.
Missing, malformed, linked, changed, oversized or mismatched artifacts remain
UNKNOWN. Directory identity checks assume trusted selected tests; they do not
authenticate against a hostile same-user process. This route establishes only
diagnostic artifact custody. Independent registration and actual public dry-run,
JUnit, body and canonical-map joins remain necessary before any filtering.

`validateMutationPerTestRegistration` performs this registration-only consistency
check with the shared capture decoder, scope validation and JUnit/body-token
traversal. Require exit0, zero body events, zero assertions and no per-body
coverage keys. Unobserved coverage must contain no counters; observed aggregate
static module hits may exist but establish no test execution. Return a detached
declaration plan and copied original execution file list. All-skipped JUnit
remains unproven for ordinary baseline/Killed classification. The result stays
registration-only with origin_qualified=false and filtered_runner_qualified=false.
Its caller must bind the separate planning capture and process/artifacts to the
existing parent receipt before using that plan as independent baseline authority.

The ordinary parent map validator also checks the public dry-run test results:
complete termination alone is insufficient. Require a nonempty Success/Skipped
array, finite nonnegative durations, nonempty IDs/names and at least one Success;
Failed, error, timeout or an all-skipped baseline remains UNKNOWN. Public runner
IDs are opaque and are not equated with body IDs or assumed globally unique.
The per-test join separately requires exact file/name tokens and body uniqueness.

The global mutant map must cover all maintained Source/partition assignments,
with explicit pending/omitted/platform gaps. Its stable identities bind Source
digest, normalized path, position, mutator and replacement; Stryker IDs are local
joins only. Reuse captured inputs, function inventory and actual test results;
do not add another project scan, AST or hash producer. Function/scenario links
without current bound evidence remain unresolved or unreviewed, never execution,
coverage or assertion proof.

Before each check, verify the actual executing VIDA CLI and involved runner versions. Use the supported `vida-agent version` command. Keep an adapter-reported version separate from the installed executable version and the Source manifest version. Record the executable, command, working directory, exact tool versions, current inputs, exit status and sanitized result. Retain full stdout and stderr separately. Bind reports to the actual current source and operation.

| Evidence class | Meaning                                                                     |
| -------------- | --------------------------------------------------------------------------- |
| Decision       | Attributable accepted intent.                                               |
| Code           | Implemented behavior.                                                       |
| Static         | Tests, inspection or integrity checks for declared inputs.                  |
| Runtime        | Actual installed behavior and attributable user testing.                    |
| GAP            | Required evidence is missing, stale, skipped, failed, partial or uncertain. |

Static proof does not grant Runtime acceptance. A writer report, caller JSON or valid schema does not prove native tool origin, review independence or authorization.

The accepted targets are exact 100% coverage and 100% mutation qualification
for maintained production functions, with task-scoped evidence as defined above.
Keep accepted legacy deficits and missing manual runs explicit.

`bun tooling/crap-gate.ts --inventory` reports maintained function identities
and static complexity for budget planning. Its `MaintainedFunctionInventory/v1`
output declares `mode: static-inventory-only` and
`qualification: not-performed`. Its additive `files` entries bind each selected
path to its byte length and SHA-256 from the same buffer decoded for the existing
function inventory; no second Source read or AST pass is needed. Successful
inventory output is fully written before exit, including through a slow pipe;
a failed stdout write does not report success. These bindings
do not establish exhaustive baseline/current correspondence or freshness after
capture. It does not measure coverage, check a frozen
CRAP plan, or establish a numeric quality PASS. The coverage and CRAP gates run
only when their tool files are invoked directly; importing them does not run a
gate or coverage collection.

For contour development, the existing producer API accepts
`runBunCoverage({ focusedDiagnostic: { mode: 'focused-diagnostic', contour,
sources, tests } })`. Both path sets must be nonempty, unique and members of
their maintained inventories. The selected import closure binds transitive
test helpers and unselected dependencies without claiming their coverage.
This route uses the same capture, instrumentation, preload, counter merge,
300000ms budget and shared coverage lock. It remains serial by default.

#### Main-runtime-core focused shard resource review

The initial focused parallel-coverage exception is the `main-runtime-core`
pilot. Its built-in resource review admits exactly the five declared test files
and `src/runtime-kernel.ts`, and only while each captured test SHA-256 matches
the review's pinned digest. The two assignments use the existing maximum of two
workers; each Bun process stays at `--parallel=1 --no-isolate`, with separate
output paths and `TMPDIR`, one shared producer deadline, complete process
receipts and one validated merged report. The callback uses already-captured
metadata and does not rescan or rehash test files. Any contour, source, test or
digest drift falls back to serial execution. A retained WSL run on Bun 1.4.5
completed both shards with 240 passing cases bound to 137 AST declarations.
The merged `src/runtime-kernel.ts` report measured 162/162 functions, 602/602
lines, 632/632 statements and 400/400 branches. The operation retains its
`BLOCKED` status while full quality qualification remains open.

The reviewed `configured-workflow` update renders two additional template
prefixes in its existing temporary project and gives the second configured
project its own prefix. The interrupted Source fixture
writes the initialization receipt before opening the ledger and binds it in
the same temporary repository. It reads shared schema and template bytes and
uses a unique directory for its package clone. The other three test digests
match the preceding review. The existing two assignments retain their
process-local mocks and separate writable fixture paths.

#### Bun-host-state focused shard resource review

The `bun-host-state` review uses the seven tests and three Source files
declared by [the contour registry](../../tooling/mutation-partitions.ts).
Only Linux `linux-proc-fd` with the captured caller identity is eligible.
Every selected test must match its captured SHA-256 pin. The Host test
owns the configured caller namespace. The stopped-Source test owns
the permitted package `.tmp` namespace derived from the captured package
identity and literal child path. The five additional files use uniquely
owned repositories and databases beneath each child's `TMPDIR`. Shared
package reads use the verified no-CAS closure. The resource review groups
the complete selection into two assignments through the existing planner.

Keep separate serial child outputs and `TMPDIR` and preserve the shared
deadline, process custody, image verification, and merged-report validation.
The canonical coverage, frozen CRAP and mutation lanes use the same registered
selection. Shard eligibility applies to focused coverage under the bound
platform and provider. The full qualification requires exact coverage,
same-run frozen budgets and assertion-confirmed mutation evidence.

The reviewed Host fault fixtures write authority records, SQLite sidecars and
producer barriers inside their per-case roots. They read instructions from the
captured caller and schema and template bytes from the package. The stopped
Source fixture writes its initialization receipt and ledger in a distinct
temporary repository. Its package clones use unique directories under
`.tmp`. Clock changes and module mocks stay inside their owning Bun process.
Source-only cases continue after a contained controller preparation failure.
Cases that use the controller refuse to retry that preparation. The test that
injects its own preparation failures restores the previous fixture state.

The historical continuation case also presents a retained receipt whose
completed wave contains the pending action ID. The fixture changes only its
own receipt row and restores the payload and digest after checking refusal.
The existing assignments, writable roots, and process boundaries still apply.

#### Focused shard reports

Focused shard outputs share the manifest's `diagnostics/runs/<run-id>`
namespace. The validator owns their single checked merge using the producer's
captured inputs and canonical maps. Both serial and sharded focused paths then
use one diagnostic projection with the existing function inventory. They emit
`VidaBunFocusedCoverageDiagnostic/v1`, including actual merged counters and
metrics. A raw aggregate-free report/v2 is not that diagnostic. Later consumers
must compare a focused v3 aggregate against the validated shard merge too.
Preserve the paired operation's BLOCKED/FAIL/UNKNOWN and resource disposition;
diagnostic publication does not establish frozen quality or resource quiescence.

A focused SDK package compatibility selection retains the full maintained SDK Source
inventory privately in that same capture. Omitted SDK Source is bound as tool
input, with no added coverage claim. Formation projection and freshness use
those complete captured bytes. The existing prepareSdkInputs callback is allowed
only when this SDK-dependent test is selected and runs inside the existing
capture after the early typecheck, before producer or immutable image formation.
Externally supplied focused input-review callbacks and historical preparation
remain forbidden. Only the fixed resource review above is synthesized by the
runner for its exact pinned contour selection.
Full-current Source/tool classification and historical SDK behavior stay intact.
Use the maintained internal SDK readiness owner; tests do not form their own outputs.

The coverage lock retains an open descriptor and an immutable, exact in-memory
owner handle until terminal cleanup. This prevents inode reuse from authorizing
removal of a foreign replacement. Copies, changed paths and hardlinked paths
cannot release the lock. Keep descriptor/path checks, original and close errors,
and UNKNOWN retention. This does not make pathname unlink atomic against a
concurrent namespace swap; no hostile-local-caller exclusion is claimed.

If an interrupted producer leaves this custody in its checkout, preserve that
checkout and its output. Continue independent diagnostics in a clean isolated
checkout of the same immutable Source, with matching qualified SDK inputs and
one final owner. Bind the new checkout in the launcher and retain its actual
output paths. A new output namespace does not resolve the old UNKNOWN operation
or authorize deletion of its lock, fixtures or evidence.

Its `VidaBunFocusedCoverageDiagnostic/v1` report lives under
`coverage/bun-unified/diagnostics/<run-id>.focused-coverage.json` and never
replaces coverage-final.json. It reports four local coverage metrics plus exact
Babel function IDs, CC and the existing function-entry-based CRAP calculation.
The original AST is observed before Istanbul inserts counters, without a second
parse. Function-entry coverage does not imply full body/branch coverage. Child
processes still need explicit bound instrumentation to contribute counters.
An exit0 establishes diagnostic completion only; frozen budget qualification
is explicitly pending. This report is not accepted by global coverage/CRAP
gates and cannot establish scope or full-quality PASS. Preserve frozen caps and
complete correspondence; the global plan remains required for final admission.
The final report stays outside the sealed runs/<run-id> directory. Do not relax
its read-only manifest/snapshot permissions to publish a diagnostic.
Focused manifests, snapshots and process receipts use the separate canonical
`coverage/bun-unified/diagnostics/runs/<run-id>/` namespace. The shared validator
selects that path from the focused schema only; global runs retain `runs/` and
the global reader still rejects focused reports. Never copy or relabel a run
to satisfy the other namespace.

For sequential whole-contour development, the existing CRAP owner also supports
`VIDA_BUN_COVERAGE_REPORT=<focused-report> bun tooling/crap-gate.ts --contour
<declared-contour> --budget-ref <published-reviewed-current-Source-commit>`.
This is a separate conservative local proof, never global admission of a partial
plan or a historical measurement. The pinned published review must cover every
declared Source. Its `current_source_bindings` must list exactly those paths and
their SHA-256 digests. The gate compares them with the focused validator's
already established Source digests, without another scan, read or hash pass.
Missing, duplicate, malformed, partial or stale bindings fail closed, including
historical reviews lacking explicit bindings; use a published review of the
actual current Source before measuring. Historical issued reports remain intact.
Resolve the current contour's review through the maintained
`latestScopedCrapBudgetRef` owner in `tooling/crap-gate.ts`; never copy a historical
pin from an earlier run or another contour. Exact Source-binding validation still
governs the selected pin. Retired callbacks retain their historical rows without
allowance transfer; the active proof uses the actual current callable roles.
The facade partition executes the complete `tests/runtime-facade-boundary.test.ts`
file, retaining all declared public behavior cases with body-local Source-module imports.
The package integration cases remain in `tests/smoke.test.ts`; that owner
also verifies identity of all five facade package-root exports. Keep both owners
registered and run the integration evidence for changes affecting that boundary.
Do not repeat unrelated integration operations for every pure facade mutant.
Changed test/module selection needs fresh compatible coverage, scoped proof and
complete assertion-confirmed mutation; no old result is relabeled current.

The gate accepts only the maintained pinned review/key
pairs and each review's actual Source scope. Caller-supplied correspondence
versions are rejected. The shared
focused validator rechecks the pinned runtime, current inputs, immutable snapshot,
manifest, process receipts, canonical instrumentation and exact per-file F/L/S/B.
The CRAP owner then derives exhaustive original IDs/CC from immutable b549951
Source and current IDs/function fractions from the validated maps; it requires
one-to-one reviewed correspondence without increasing any saved cap.

This bounded mode requires saved maxCC=originalCC, maxCRAP>=originalCC and
currentCC=currentCRAP<=originalCC at exact current coverage1. Since original
CRAP=originalCC+originalCC²(1-originalCoverage)³>=originalCC for every possible
originalCoverage in[0,1], this stronger bound proves numeric non-regression
without reconstructing or admitting the missing historical coverage/CRAP.
Unmatched/new/removed callable roles or unsupported reviews remain GAP.
Its run-keyed `VidaScopedCrapBudgetReport/v1` preserves the original diagnostic
schema and binds its exact parsed bytes, input closure, frozen Git version and
per-function proof. It never overwrites the global CRAP report. This receipt is
one kind of evidence: complete contour closure separately requires compatible
exact coverage and100% assertion-confirmed Killed mutation evidence. UNKNOWN,
runtime/compile errors, missing suites and timeouts remain non-kills.

`VidaScopedCrapBudgetReport/v4` adds explicit `cross_role_identity_reuses` to
reviewed-pairs proofs when removal or movement lets a retained role occupy a
different original role's lexical ID. Each edge names that occupied identity,
its actual retained original owner and a review rationale. The producer and
projection reader share one exhaustive edge validator: missing, duplicate,
foreign, surplus or misdirected edges fail. An edge supplies no allowance;
removed roles remain successor-free and retained roles keep their own original
ceilings. Existing v2/v3 reports and independently capped adapter reuse retain
their original meaning; they do not claim v4 ownership proof. A v4 review must
be independently reviewed and pinned before numeric use. Projection remains a
local owner-reported proof, not independent remeasurement of the published
budget or global qualification. Current CC=CRAP<=original CC and exact coverage
are still required; the reader does not independently reload reported CRAP caps.

## Counter validity

CRAP tooling reads AST locations and coverage counters through checked types.
Counter values must be non-negative safe integers; do not coerce malformed
values into covered evidence. Each provided location requires a valid start
with an integer line of at least1 and an integer column of at least0. Reject
invalid locations before mapping; do not skip them or substitute column0.
The pinned Istanbul implicit false arm of an `if` without `else` has the exact
empty location `{start:{},end:{}}`. Accept this sentinel only as the second arm
of a two-arm `if` when the complete branch map matches the canonical map
generated from captured Source bytes. It still requires its own covered counter;
unbound empty coordinates, map drift and forged locations deny. Reuse the
validator's transient canonical Source maps in CRAP validation; do not generate
a duplicate instrumentation pass or substitute decoded report maps.
Check coordinates against the actual source line length. A large integer column
must not move a statement into a later function or remove it from the denominator.
Missing function/file/statement coverage stays uncovered. Keep source-fingerprint
checks, exact function mapping and nested statement ownership. A clean lint or
type result for the gate does not prove that product coverage or CRAP passed.
