# Agent runtime system specification

Owner: agent product maintainer. Class: canonical living system specification.
Repository-only source trace: [the repository delivery decision](https://github.com/pomazanbohdan/vida-stack-lite/blob/2caf6ea736f824e4eb29c619fc295ea687902b55/AGENT.sidecar.md#native-only-public-delivery-decision).
This trace is not an installed consumer dependency. Current clean-project qualification
supersedes historical existing-consumer unblocking for the CLEAR development task.
This document defines the target behavior; its presence does not certify that
the distribution, migration or Runtime acceptance gates have passed.

## Authority and responsibilities

Module boundaries follow one cohesive responsibility and observed change coupling.
HostState remains the single owner of transactional Work, Ledger and journal CAS.
Pure contract and validation helpers may be extracted without a second state
owner. Command entrypoints keep parsing, dispatch and public errors; existing
focused handlers own their command behavior. File size prompts a boundary review
and does not impose a fixed line limit.

Operational context uses compact projections with typed work, attempt, operation
and state-version IDs. Consumers retrieve the exact evidence when needed. Large
durable receipt bodies retain their integrity and are not routine prompt context.
Preserve retained evidence in its original format. There is one owner for
each maintained rule and specification.

Maintained handwritten program Source, including CLI/bootstrap, development
tooling, tests and helpers, uses TypeScript. Existing JavaScript is migration
work, not an exception to completion. JavaScript SDK and runnable delivery
outputs are generated artifacts with declared Source bindings. Native shell and
PowerShell installation adapters retain their platform boundary. A TS-only
development gate rejects handwritten JS/MJS/CJS/JSX in declared Source roots;
compiler/lint and behavioral evidence remain independent. Migration preserves
public interfaces, executable/bundle closure, ownership, CAS, UNKNOWN and frozen
per-function budget correspondence.

The runtime preserves one project-owned configuration and one attributable
lifecycle authority. Human business intent constrains system behavior; code,
tests and local receipts provide separate evidence. Caller JSON and tool
reports do not authenticate approval, native execution or user acceptance.

An active consumer clean-initialization journal fences ordinary configuration
authorization, initialization and workspace database opens until its owner
verifies the exact fresh outputs, receipt and legacy intent archive and retires
the journal without replacement. The existing initializer may finish the exact
prepared legacy intent while the same exclusive admission is held and the
active journal witness remains unchanged. This fence does not activate `.vida`
or establish delivery or Runtime acceptance.
Initial journal publication requires the existing exclusive init/config gate
and both receipt locks in legacy-v1 then project-v2 order through fresh binding
verification and journal creation. Receipt binders retain their existing locks
and recheck journal presence before binding effects; they do not acquire an
exclusive gate. Gate-only inspection under a live proof lists the directory
without opening another SQLite connection. Its owner checks outside receipt-lock
sidecars and retains the journal after an issued callback failure.
The current Source exposes strict `clean-init plan|inspect|apply|resume|retire`
routes. Apply binds exact local consent, current recapture and absent pending
bytes; archive, witnessed initialization, private release verification and
metadata retirement use the existing effect owner. `clean-init plan|apply
--executor-model MODEL` accepts the supported scalar grammar and stores the
exact value in the strict v2 journal request, where the immutable plan binding
covers it; apply re-capture with a missing or changed model refuses before
effects, resume/retire replay the persisted request only, and the witnessed
initializer renders `agents.profiles.executor.model` from that bound request
after product-model expansion while every other rendered byte is unchanged. Publication reuses the
gate-only admission predicate: any `.vida` entry beyond its storage gate is
refused before pending publication. Publication also requires the configured
Host database path to remain an existing private regular file under the
captured configuration; an absent or unsafe Host database refuses before
pending publication. Supported apply requires captured legacy
YAML; `.vida` product data is unsupported. Current local Source proof includes
a combined native fault/recovery case at1 executed/28 assertions/0 failures
and public apply/release/retire at1/15/0. Raw JUnit corrects the retained Luna25
count. Root R8, prepared, publication/refusal, CLI, formatter/lint/four
typechecks, AST and help/inventory checks closed successfully. The
[Task3 record](plans/runtime-project-model.md#task-3--clean-initarchiverepair-effect-owner)
binds exact receipts and independent review. Earlier four full-path timeouts
remain UNKNOWN; closed failures retain their status. The
[delivery record](next-actions.md#current-delivery-state) binds the installed
Windows archive-recovery proof. Full qualification and attributable user
Runtime acceptance remain open.
A stored `ConsumerCleanInitializationOperation/v1` journal has no reader. The
[V2 journal codec](../bin/consumer-clean-initialization-v2.ts) and the initializer
refuse it by name and leave its bytes unchanged for the owner; it still fences
ordinary initialization as a present pending journal. The V2 frozen plan binds the
request, declared root/runtime identities, exact archive destinations, directory
inventory and file sizes/hashes. Progress and subsequently captured prepared facts
are outside that plan binding; the effect owner separately binds every complete
journal image by its exact raw bytes for CAS. Declared identity and completed flags
grant no physical proof or authority. Data validation performs no consumer
filesystem observations or effects.
The clean profile permits 10,000 inventory entries, 64 MiB per file, 512 MiB
aggregate and 8 MiB serialized UTF-8. Its scoped canonical-node allowance preserves
the ordinary ingress limits. Directory closure, path collisions, archive/move
scope, prepared bindings and phase consistency are checked before returning a
deeply frozen independent record. The `initializing` phase permits a null prepared
DTO only while initialization is not started, so the existing read-only helper
can capture that DTO; issuance requires its prior persistence. These contracts
do not establish a connected publisher, recovery flow, installed artifact or
Runtime acceptance.
The executing initializer exposes a read-only package binding before consumer
project directories exist. It observes the package version from the same
manifest bytes included in its ordered resource digest, compares fresh bytes
with the immutable package reader, and reports the package directory identity.
Prepared initialization reuses that binding and rechecks package identity after
rendering. Default rendering and explicitly selected copied bundles retain their
existing routes. These package observations do not establish executable artifact
identity; delivery evidence supplies that separate binding.

The read-only V2 plan captures the current file inventory and the configured
preservation bindings before any consumer effect. The plan protects `.agent/work`.
Project relocation uses the governed configuration route and its own inventory.
Read-only metadata may reuse the already-qualified live Windows native binding,
with current configuration, module-cache, getter, binding and method checks before
use and after asynchronous hashing. File content is read afresh. Ordinary
custody and mutation APIs retain full package-tree attestation. File identity
alone does not prove single-link custody; the complete file observation rejects
hardlinks. These best-effort observations are not an atomic snapshot, quiescence
proof, apply authorization or Runtime acceptance. The apply owner binds the
selected plan to the current project configuration and exclusive admission.

Local execution assumes a trusted orchestrating session and its observed
built-in tool results. Before authoring `LocalSourceWriteAuthorization/v1`,
the controller establishes actual user authorization from the current
conversation. That artifact is a scoped cooperative declaration and reference:
the CLI checks its consistency with the work, configured writer, source scope,
live lease and policy/CAS bindings. It does not authenticate the human directive.
The declaration cannot establish independent review, delivery authorization or
user Runtime acceptance. Local coordination does not promise physical exclusion
of a malicious local caller with full filesystem access; containment, exact file
ownership, policy checks and freshness remain technically enforced.

Mastra owns the configured stage graph, suspension and session snapshot. The
runtime owns work identity, exact repository/project/thread binding, ownership,
leases, coordination, artifact integrity and CAS through HostState. Cedar WASM
authorizes operations in-process. VIDA validates the finite configured policy
and evidence contracts. Configuration alone does not prove that a
particular action passed enforcement. Native session tools remain the current execution adapter.
The CLI prepares and issues typed actions, accepts bounded actual reports and
checks freshness before progress. Uncertain issued actions are not reissued.

Mastra is the only workflow engine. VIDA owns the finite configured tool-policy
checks in `operation-policy.ts` and the adapter in `policy-workflow.ts`. The
exported `RuntimeKernel.runGovernedWrite` supports direct SDK calls outside a
Mastra Agent, so its preconditions, result contract and configured session limits
must execute at one common VIDA boundary. Preserve policy-only evaluation without
execution. Do not add a generic rule language, second scheduler or policy engine.
HostState retains attributable approval, operation reservation, CAS and UNKNOWN
fencing; Cedar retains authorization. Reuse those implementations. Keep current
v1 configuration and receipt shapes, including their existing field names;
renaming a field is not a prerequisite for removing the library. Existing public
SDK operations remain supported through the same contract boundary.
Each governance session has one Mastra graph and an isolated in-memory snapshot.
Approval records a decision without advancing the stage; the next evaluation
advances it. Recording a result advances only the final stage when its configured
result condition passes. Required-stage evidence lives in that same snapshot.
The graph runs no tools and consumes no Host approval. Its explicit SDK reset
clears policy state only; it cannot reset a durable reservation or replay an
uncertain operation. A reset of the current stage resumes that suspended step.
Cross-stage policy reset uses Mastra's explicit time travel over pure steps.
The direct-call guard counts denied attempts and completed or failed executions.
It reserves concurrent capacity before an effect. Invalid and error-shaped
results cannot complete a Host reservation.
Preparation failures stop before policy evaluation and the writer. They still
count as one denied attempt. `GovernanceDenied` returns a safe message and a
finite `decisionName`: `configuration`, `envelope`, `authorization`, `approval`,
`reservation` or `cleanup`, with `decisionSource: preparation`. Raw input and
adapter messages are not copied into the public reason. Diagnostic causes are
retained. A failed reservation abort retains operation custody and both errors;
it does not authorize a new attempt or replay.
The current dependency comparison is recorded in the
[framework reference registry](research/agent-framework-reference-registry.md#mastra-and-edictum).

Runtime timing is observational. Classify error metadata from own string data
properties; ignore accessors and non-string values without invoking their
methods. Validate clock results as bigint and thresholds as finite positive
numbers before comparisons can coerce a rejected value. Invalid clocks report
the clock error; invalid thresholds reject before the action. Preserve the
action's result or original rejection and the existing timing event contract.

## Dynamic engine requirements

The engine core of `EPIC-CONFIGURABLE-AGENT-SYSTEM-001` is P2 development.
The target includes dynamic child tasks, loops and adaptive model/effort routing.
UI and full business task management are separate work. Task kinds remain the
shared fixed set; configuration selects their flows, not new business task types.
These requirements define the target. They do not certify implementation or
installed readiness. Packet delivery and correction of known-failed read-only
waves remain current P0 bug work. Complete blocking defects first, then P1
optimizations, before this P2 development. New completion profiles, routing,
child execution and pre-commit expansion do not block the current bug delivery.

| Concern          | Required behavior                                                                                                                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flow definition  | Registered agent, tool and subflow blocks declare typed inputs, outputs and effects. Conditions and failure routes use typed results; configuration cannot execute arbitrary code.                                                                                                                                        |
| Inputs and gates | Every reachable path supplies required inputs before an action is issued. Required policy/security gates cannot be bypassed by a branch, skip or child. Mandatory task/context packets retain their complete typed body and evidence references.                                                                          |
| Scheduling       | Independent branches may progress when their own dependencies are satisfied. Explicit joins wait for their declared inputs and define failed, skipped and partial results. Mastra remains the execution and snapshot owner.                                                                                               |
| Child execution  | Each child has stable parent/child identity, typed input, acceptance, scope, dependencies and result. Admission, ownership, attempts, cancellation, recovery and parent join remain explicit. A parent grants no child Source rights.                                                                                     |
| Loops            | Each iteration has stable identity, persisted decisions and a typed exit condition. Progress, no-progress, resource exhaustion and cancellation are explicit outcomes. Resource policy introduces no implicit total-duration limit on ordinary launcher work.                                                             |
| Adaptive routing | Select registered model/effort profiles using declared capabilities and human policy. Record configured, issued and observed settings separately. Fallback is bounded and explicit; unavailable capability returns GAP. Issued settings remain immutable.                                                                 |
| Plan evolution   | Freeze the base plan and record validated expansion/branch decisions. Restart preserves decisions and custody. Expansion cannot rewrite issued bodies, original attempts or prior outcomes.                                                                                                                               |
| Failure recovery | Correct known-failed read-only work through supported same-attempt operations, retaining exact reports and beforeimages. UNKNOWN effects are never automatically reissued. A source-writing action whose adapter dispatch path cannot prove a single dispatch is UNKNOWN. HostState retains ownership, policy and CAS authority. |
| Completion       | Select Source, research, artifact or deployment completion by the task's declared outcome. Verified product Source-only completion need not deploy. VIDA self-development still updates the whole qualified runtime before dependent effects. Work completion, installation and human Runtime acceptance remain distinct. |
| Compatibility    | Version zero targets clean initialization and one current format. See [final-state-only evolution](#final-state-only-evolution). |

Acceptance covers conditional producer reachability, required inputs and joins,
restart, child admission and parent results, loop exit/no-progress/exhaustion,
model restrictions and fallback, known-failed correction and UNKNOWN no-reissue.
Actual test execution evidence is assessed separately from a tester's report.
Audit F04 effective reachability and F05 acceptance remain validation questions;
the audit alone does not establish reproduced defects. No additional UI, provider
integration or token/ROI benchmark lane is implied by this engine scope.

### Final-state-only evolution

Version zero supports one current schema and reader per artifact. Recreate
generated state from current inputs in a clean workspace. Remove obsolete
migrations, readers for past revisions, fallbacks and their exclusive tests
with their last callers. Old workspace conversion is outside release criteria.
Keep original user files and retained evidence intact. A new workspace derives
its own identity and obtains fresh authority. Preserve current-operation CAS,
leases, crash recovery, exact retries and protection against concurrent writes.
These checks apply throughout the lifetime of the current workspace.

## Initialized project layout and upgrades

The approved product-model change is specified by
[the current model decision](decisions/configuration/runtime-project-model.md)
and [its implementation plan](plans/runtime-project-model.md). User annotations
require the target Codex identity `codex`, a runtime-owned work-type catalog,
generic product-configured parent/child combinations, type-visible keys with
number preservation, and user prompts for missing material init/config choices.
The actual current Source and installed runtime do not acquire these capabilities
merely from this specification. Strict artifact changes require their supported
repair/adoption owner before activation. The approved delivery includes temporary
CLI acceptance, PATCH release/external update and the repository-bound
[clean-init authorization](decisions/configuration/clean-init-authorization.md).

The approved target keeps product Source in its configured product roots.
This repository maps Agent to `packages/agent`, Codex to `packages/codex` with
target ID `codex`, and Powers to its separately owned `packages/powers` root.
The current initialized consumer's legacy Codex identity requires explicit
conversion or clean adoption; this target is not a claim of completed migration.
An initialized consumer keeps VIDA configuration, local
instructions and operational state under `.vida`. Root `AGENTS.md` is only the
discovery entry; it points to the project instruction and source map in `.vida`.
Package-owned instruction Source remains in the runtime package.
Initialization does not copy product implementation, dependencies, bundled
schemas or maintained templates into `.vida`. Project instructions are generated
instances or owner-authored additions; their maintained Source and upgrade code
remain in `packages/agent`. Root discovery is the only integration entry outside
`.vida`; business and product documents keep their project-owned locations.

The split `.vida` configuration layout in this section is an approved target,
not the current initialization output. The implemented initializer manages
root `AGENTS.md`, `AGENT.sidecar.md`, `agent-runtime.config.v1.yaml` and the
project documentation-policy file. Configuration plan/apply/inspect/resume
operates on those current integration outputs. Adoption of the split target
needs its own supported transition and active-artifact repair; ordinary use of
the current initialized repository does not require that migration.

The Source initialization/configuration owner implements public plan, apply,
inspect and resume operations. Native delivery and user Runtime acceptance
require separate evidence. The existing strict `init --reconcile-existing` behavior and
`RuntimeInitialization/v1` schema bytes remain unchanged. Configuration has one
journal, `ConsumerConfigurationOperation/v2`, in the existing pending namespace;
its request is either the mapping request or the product-model request. The
configure executor owns it. A retired `ConsumerConfigurationOperation/v1`
pending or archived journal is refused without effects and is finished only by
the runtime version that wrote it. An unknown, invalid or already pending
operation denies new work.

Plan is read-only: it creates no gate, Host database, metadata or other files.
It derives the bundle from the executing package, not an operator-supplied
bundle. Its public result contains only a canonical request, opaque runtime
bindings, operation ID and change summary; it contains no raw configuration,
policy, target bytes or secrets. Apply must recapture and derive the targets
internally and compare the frozen binding before effects. A Source plan does not
establish the identity of a separately installed native executable.

Eligibility requires no Host database and either no initialization receipt or a
valid receipt with pending workspace binding. A bound workspace, any known
Host database, active ownership, ambiguous ledger or unknown observation denies
configuration. Planning reads all four existing integration outputs and preserves
their unrelated content. Existing project IDs cannot be removed or renamed;
new projects use the initialization template defaults. Preserve custom project
and integration fields, unrelated providers and roles, and YAML comments where
supported. Current bundle adoption rebases package-owned local knowledge locations
from the previous bundle prefix to the executing bundle, preserving their suffixes
and validating the target resources. Team project allowlists remain unchanged unless the request explicitly
grants a named existing team access to a named desired project. Duplicate and
unknown grants are denied; no project access is inferred from project creation.
For a pending receipt, the current planner only supports matching template hashes
from the executing package; changed historical templates require separate old
bundle validation and are denied. A gate file alone is not Host database state;
plan is preliminary and apply validates admission and refreshes observations.
Only documented structured project-root references and selectors may
be rebased; ambiguous transformations deny the operation.

Apply and resume use the existing `.vida/storage-admission.v1.sqlite` exclusive
gate under a structurally closed schema. Durable pending intents and a fresh
pre-open callback under the normal shared gate fence partial operations; no gate
state transition is required. The exclusive callback supplies `assertActive`. A new pending operation is not
a second ledger. Filesystem and
SQLite updates are not jointly atomic. For an uninitialized consumer, complete
and archive the configuration intent before the caller separately invokes strict
initialization; do not fabricate adoption provenance.
Apply may establish an absent `.agent` directory only after validating the fresh
plan under exclusive admission. It must recheck root identity, archive absence
and the complete binding after directory creation before issuing the intent.

Explicit project relocation preserves stable project IDs. The Source planner
requires pre-existing empty destination containers, same-volume paths and the
supported path profile; it denies root-dot moves, metadata paths, reparse points,
collisions and unsupported files. Under the gate it freezes the journal and
uses no-replace moves for regular single-link files, with native identity and
content checks. Directory identity and entries are observed; directories remain
unowned and are not deleted. Plan counts are projections; actual retained empty
source directories are reported. No ADS-absence gate is claimed.

Apply rederives the bound plan, moves files and CAS-updates policy and
configuration before updating a pending receipt. Resume uses the same operation
and frozen request, accepts only a positively observed valid prefix and handles
an exact archived completion after a lost acknowledgement. UNKNOWN effects
remain fenced. A plan or Source implementation does not prove native delivery,
physical installation or attributable user Runtime acceptance.
The configuration entry is `.vida/project.yaml`. It contains project settings
and references `.vida/agents.yaml` and `.vida/flows.yaml`. Each component owns
disjoint fields. One loader resolves them through the safe repository boundary,
validates each component, composes one configuration and validates its cross-file
references. The effective binding covers every input. No implicit deep merge,
host-dependent search path or network schema lookup selects configuration.

| File           | Schema                 | Owned configuration                                                                                    |
| -------------- | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `project.yaml` | `VidaProjectConfig/v1` | Repository, projects, paths, policies and remaining runtime settings; fixed local component references |
| `agents.yaml`  | `VidaAgentsConfig/v1`  | Agent profiles, role instructions, tool and egress policies, teams                                     |
| `flows.yaml`   | `VidaFlowsConfig/v1`   | Workflows and workflow bindings                                                                        |

All components share one `config_id` and declare independent content revisions.
The project revision maps to the composed `config_revision`. Conversion creates
the agents and flows documents at revision 1. Their revisions do not claim an
inferred history. The internal configuration keeps `AgentRuntimeConfig/v1` and
its existing `version: 1`. Composition reuses its schema and reference checks.
The exact-input binding includes all three fixed paths and their complete UTF-8
text, including metadata. A content digest of the composed value alone is
insufficient for that binding. The three inputs together are limited to 4 MiB;
YAML and structured snapshots reject nesting beyond 64 levels before traversal
can overflow. Parsing or conversion alone never grants loaded-config authority.

Project-context construction rechecks the current configuration after the final
selected path profile's filesystem validation and before returning the context.
The initial configuration authorization and per-profile path checks remain in
place. Later configuration changes still require the existing context validation.

Local instructions and their source map live in `.vida/instructions` and
`.vida/AGENT.sidecar.md`. Work, coordination, planning and temporary state use
separate operational subdirectories. One path resolver supplies all consumers.
The shared resolver owns both configuration locations and Host/Mastra database
names. Readers, writers and persisted relative pointers use that same mapping.
It operates on validated configuration; configuration ingress, safe filesystem
access and Host authorization retain their existing responsibilities. Resolution
does not probe old directories, choose a fallback or create state.
Documentation policy includes managed configuration and instructions; it excludes
only operational subdirectories. It must not exclude all of `.vida`.

Every managed structured artifact and instruction declares its schema identity.
JSON/YAML keeps the `Type/vN` convention. Markdown uses a small YAML frontmatter
with `schema`, stable `id` and `revision`. Schema version describes the format;
revision describes the content. The runtime package version is separate.
Schema definitions retain explicit `$schema` dialect and versioned `$id` values.
Use current instruction formats. Unsupported formats fail with a path-specific
action while preserving owner bytes. Clean initialization requires no registry
of past schemas or upgrade operations.

Initial intent publication uses the
pinned, attested `@openclaw/fs-safe` `Root.create()` no-replace operation. It exposes
the complete frozen intent or no target on a successful publication, within the
provider's declared containment profile. Linux uses the attested native
descriptor-relative provider; Windows retains `windows-best-effort-v1`. This
does not claim power-loss durability. If publication acknowledgement is
interrupted, reconcile only the same operation id and exact complete image; an
absent or conflicting image remains UNKNOWN and starts no source effects.
SQLite changes use a transaction; file changes use the existing journal and
atomic replacement. A database transaction alone cannot make arbitrary file
writes atomic. Readers cannot admit partially applied state.
Existing-storage merge stays blocked while the legacy storage overlap exclusion
is unproven. This intent repair does not unblock existing consumers.

Upgrade text images are fresh, bounded, no-follow observations on every call.
Absence is checked twice; present bytes use verified capture and strict UTF-8.
Linux observations deny active CAS, reclaim, quarantine and unresolved backup
state without creating reader sidecars. They grant neither a multi-file snapshot
nor write authority. The operation lock, maintenance fence and actual writer CAS
remain required; capture errors preserve the existing failure/UNKNOWN handling.
The Windows provider retains its declared best-effort capture profile.
Provider checks require own data descriptors for the module binding getter
and its pinned native methods. They refuse substituted accessors without
invoking them. Once the provider records its module cache identities, both
capture and mutation refuse missing or replaced entries before loading.
Mutation rechecks the resolved native path and attests current package bytes.
The optional Windows large-file custody capability observes one regular,
single-link file up to 64 MiB as its identity, exact size and SHA-256. Its
no-replace move snapshots and validates the caller's expected tuple before
asynchronous hashing, verifies the same identity, size and digest at the
destination, and leaves uncertain effects to caller-owned reconciliation.
This is Windows best-effort containment, not a multi-file snapshot or a Linux
capability. Existing 8 MiB read and move limits and the 32 MiB relocation
aggregate limit remain unchanged. ADS preservation requires native qualification.
The optional Windows directory custody capability moves the exact observed
directory with the pinned native identity-bound no-replace rename. It retains
source and parent handles and checks root, ancestor, pathname and directory
identity before and after the effect. Recovery reports `already_moved` only
when the source is absent and the destination has the expected identity.
`NOT_APPLIED` requires proof that no rename was issued, the original source
remains and the destination is absent; ambiguous effects remain `UNKNOWN`.
The caller owns recursive inventory, content and stream verification, provenance
and its recovery journal. The capability grants no creator or deletion rights
and never archives the live admission gate. It retains Windows best-effort
containment and adds no Linux capability, tree snapshot or durability claim.
Only the frozen parsing/validation result for one exact original YAML string may
be reused. Each decoded operation still validates its complete plan and progress;
live dependencies, bundle, output and ownership checks are never memoized.
SQLite sidecar absence checks also use fresh read-only observations, preserving
their before/after checks and the real admission transactions and native locks.
Upgrade-marker and activation/output presence probes use that same no-write
observation when the provider exposes it; providers without it retain their
existing existence check. Observation failures propagate without a fallback retry.
Actual configuration/activation/history byte reads retain their original locked
readers, validation and before/after rechecks. These presence probes grant no
write authority and do not replace storage admission or effect-time CAS.

The closed-image merge validates each SQL row under the ordinary canonical JSON
limits before hashing its deterministic table/row aggregate. That internal
aggregate is not one public ingress document: use the existing bounded canonical
component seam so the10,000-node ingress cap does not reject an otherwise valid
100,000-row input. Retain the8MiB canonical byte cap, depth cap, per-row limits,
4MiB image bounds and native row/schema checks. Previously accepted aggregates
retain identical canonical bytes and digests.

The target initialized workspace has exactly one persistent SQLite database,
`.vida/work/workspace.v1.sqlite`, shared by Host, ledger/history and workflows.
Storage admission must not introduce another SQLite database. Its replacement
must preserve concurrent ordinary WAL access, connection-lifetime exclusion
against maintenance and relocation, exact owner/file identity and close-retry
custody. A short transaction or persisted lease row alone does not prove those
properties. The replacement and bundle-owned repair must qualify before an
active reader/layout switch; never delete an existing gate or replay UNKNOWN
to make the workspace appear compliant.

Closing a read admission expires its ordinary access authority immediately,
even when native close fails. Keep the exact connection with its existing
cleanup owner and retry before admitting another read or exclusive owner.
An associated source and gate have one paired cleanup owner: source close
precedes gate close, and each retry pass makes at most one gate close attempt.
An unbound lease retains only its gate cleanup owner. Internal open capture
records the exact handle synchronously before any fallible check; invoking
capture transfers cleanup custody even if that check throws. Capture grants
no verified identity, admission or execution rights. Preserve both operation
and cleanup errors rather than replacing one with the other.
Engine readers retain their exact admitted close owner, then the upgrade-inactive
and physical-file identity fences in that order. A failed read and failed close
or fence retain both causes; a sole failure preserves its identity. Successful
cleanup leaves the original return or rejection unchanged.
The public consumer migration wrapper owns its connection immediately after
open, including package snapshot and binding preparation. Setup failure must
close through that paired owner before propagating the original error; if close
also fails, report both errors and retain the exact handle for the existing retry
path. No migration callback or maintenance acquisition follows failed capture.
Restore validates the persisted beforeimage's exact three canonical table keys,
array values and bounded persisted SQL row identities/digests before marking it
restoring, then revalidates the current plan before any file callback. Missing,
extra, non-array or foreign-workspace rows are corruption, not empty state.
Existing Work/Ledger pairing, column, admission and maintenance checks still
precede restoration effects.
Inside the restore transaction, stage the exact SQL beforeimage and verify its
readback before invoking the file callback. An insertion/constraint failure must
not invoke that callback. Recheck exact rows afterward; callback failure rolls
back staged SQL while retaining the same restoring operation and held fence.

The current separate storage-admission database remains a compatibility
implementation GAP against that target. Its uninitialized exact zero-byte file
may be completed under an exclusive
SQLite transaction, including after interrupted exclusive file creation or an
`EEXIST` creation race. This does not establish authority from creation timing.
Require the captured parent/device/inode, the opened connection identity, exact
zero physical bytes under the lock, an empty user catalog and the finite fresh
logical page count before creating the closed workspace-bound gate metadata.
Reject persisted nonzero empty or malformed databases and unexpected sidecars;
never recreate source storage or settle/replay a product UNKNOWN operation.
Existing complete gate metadata must match the current workspace. Upgrade
inspection may accept only this verified gate in an otherwise empty `.vida`;
it grants no product-state admission, publication or activation.

Resume uses the same operation and recorded progress. It never repeats an
uncertain effect. Unknown future versions produce an actionable upgrade error;
normal reads never rewrite older files. Only the migration reader interprets
supported older formats. Preserve owner-authored configuration and instructions;
report conflicting local edits instead of silently overwriting them.

The upgrade implementation and recovery path must precede any active schema or
layout change. Fresh CLEAR initialization creates current `.vida` state without
importing archived attempts, leases or UNKNOWN operations. Runtime installation,
project migration and Runtime acceptance remain distinct results.

## Package and consumer boundaries

The repository project registry declares `agent=packages/agent`,
`plugin=packages/codex` and the separately owned `powers=packages/powers`.
The Codex directory change preserves the stable project ID `plugin` and its
package identity. Project registration does not add a Bun workspace or merge
product distribution ownership. Existing Git history and origin are preserved.
Predecessor framework code is inactive provenance, never an active fallback.

Workflow-owned paths retain exact, well-formed Unicode string identity. Reject
unpaired UTF-16 surrogates before native path or filesystem conversion can replace
them with U+FFFD. Existing portable segment, relative-path and historical-wildcard
rules remain in force; a path predicate does not grant filesystem authority.

Project-upgrade bundle identity and admitted runtime-package Source bindings
are recomputed from every current package code path at each existing ownership
and effect fence. Linux may use a verified
one-file byte observation without creating read-side CAS artifacts: bounded
no-follow, single-link capture must reject changed file metadata, changed root
or ancestor identity, and observed CAS/reclaim/quarantine/backup custody. These
checks are observational and never reclaim or repair state. Unsupported
providers retain the existing guarded reader. Write ownership, durable syncs,
authorization and UNKNOWN recovery stay unchanged. This observation does not
establish a coherent multi-file snapshot or exclude a hostile same-UID writer;
callers retain all current bundle hash and freshness checks. Runtime-package
Source snapshots prefer this capability when available; missing required files
deny capture rather than becoming absent runtime entries. Mutable TaskSource
and ordinary declared-source snapshots retain their cooperative stable reader.

Initial local admission derives its runtime-config schema digest from the exact
required schema entry in that operation's complete runtime-package Source
snapshot. A missing schema entry or digest denies Work, lease and execution
effects. Preserve the existing durable admission-cutoff record, which precedes
scope preparation and blocks rollback after an observed admission attempt.
Do not bind the schema to a second independently read image or cache it across
operations. Later ownership/effect freshness checks still capture and compare
the current complete package binding independently.

The only public agent distribution is one native `vida-agent` executable per qualified
OS/CPU target, embedding the exact Source-selected Bun. Direct installation, public commands and first
run require no external Node, npm or Bun executable and no first-run network
bootstrap. Every existing public SDK export remains a maintained library
interface; an executable does not replace in-process imports or declarations.
Public agent CLI installation through npm is not supported; npm artifacts serve
SDK library imports only. Source development/publication tools may have their own
prerequisites. Native delivery binds the complete selected artifact, declared target and successful
formation provenance. Task behavior is verified in development, not at installation.

The PATH command preserves supported public commands, aliases, arguments, exit
behavior and `vida-agent instructions --path NAME`. A missing or misspelled
instruction name fails closed with `INSTRUCTION_NOT_FOUND`, lists the valid
instruction names and, when one is close, the nearest name; it does not expose a
raw filesystem error. Immutable embedded schemas,
templates, instructions and native/WASM resources materialize when physical paths
are required into a private cache bound to the product version and exact payload.
Unsafe paths, partial publication, tampering and conflicting materialization fail
closed; original guarded-filesystem native attestation is preserved. Consumer
YAML, project documents and database/WAL/SHM remain external under the explicit
`--project-root`. Generated instructions use public discovery, not a copied
implementation or machine-specific installation path. Generic runtime behavior,
ProjectContext, ownership/CAS, maintenance, Cedar, fs-safe and Mastra/LibSQL
semantics remain unchanged. A convenience ABI or loader flag is not established
as a supported mechanism without actual target qualification.

The LibSQL persistence smoke closes its owned store before removing the temporary
database root. Failed close or removal rejects with the cleanup cause and the
retained root path. If work also fails, preserve work and cleanup causes in that
order, including an undefined thrown value. A successful result is returned only
after cleanup completes; `cleanupDeferred` is false in that result.

CLI help is a maintained public contract. `vida-agent --help` lists every
top-level command, alias and global option. Each command supports `--help`
with its purpose, syntax, options, types, required values, defaults, supported
values, conflicting options and a minimal valid example. Nested modes expose
their own option sets without requiring the reader to inspect Source. Use one
command/option declaration for parsing, dispatch and help where applicable;
do not maintain a second manual command inventory. Help returns successfully
without project initialization, credentials, network access or mutation.
Compatibility aliases route to the same help. A development gate checks public
command/option parity and behavior; an undocumented public option or a help
option rejected by its parser fails that gate. Isolated native help checks
provide behavior evidence, not installation or Runtime acceptance.

Standalone `init` and `vida-agent-init` reject invalid option syntax with the
same usage diagnostic as the init entrypoint, before accessing the runtime
cache. With syntactically valid arguments, the standalone verifies the full
resource inventory before initialization.

Recognized `GAP-VIDA-RUN-CLI-*` failures retain their code-defined public message
before phase/reason inference from parser text. This keeps unsupported-argument
diagnostics stable when usage text contains lifecycle option names. The blocked
JSON envelope, exit code 1, existing next-action suffix and runtime/context
detail mapping remain unchanged; private parser text is not exposed.

Source native construction uses the pinned Bun compiler and a frozen production
install into a private physical copy. It includes the existing package-owned
code, schemas, instructions, templates and production native/WASM resources in
one executable. The executable serves its own Bun child runtime. It creates no
consumer dependency installation or first-run download. Native build outputs
bind current source inputs and one actual target; their presence grants no
release qualification. SDK packing derives a separate library manifest that
excludes native assets and standalone scripts while preserving exports.

Physical resource publication uses an exclusive per-payload lock, private sibling
staging and a single rename. Concurrent callers reuse only the complete verified
result. A bounded wait rejects an unfinished or uncertain publisher without
stealing its lock. Failed private staging remains available for inspection.
Before a command uses the materialized runtime, it checks the exact regular-file inventory and bytes; partial, changed,
linked, hardlinked or foreign entries reject without replacement. Consumer state
is outside the version/payload cache.
The immutable cache is reconstructable executable data. The owned publication
lock is flushed before file writes; cache files do not require individual
persistence flushes. Namespace publication remains atomic and every launch
verifies all bytes before using them, so an incomplete cache after interruption or power loss
rejects. This policy does not alter database, source, approval or release-journal
durability.
Version and help use the same public CLI formatter with the immutable compiled
manifest and do not materialize or read unused runtime resources. Unsupported
commands report the public CLI error before resource selection. Version and help
grant no work, source-write or Runtime authority. Instructions and the exact read-only
install --check route materialize one immutable discovery view: all instructions,
the existing installer-protected inputs, maintained bunfig.toml and public CLI/formatter. They use
the same lock, exact inventory and byte checks, with a view-specific payload
identity; unused production dependencies are not materialized. Any runtime, initialization or other install route uses the complete payload in its separate immutable cache.
The discovery view does not establish dependency, full-product or Runtime
qualification. Runtime resource creation uses at most
eight disjoint asynchronous file writes per batch and waits for every write to
settle before any failure releases the ownership lock or permits publication.

The SDK library package derives its root from module location and validated
identity, owns dependencies and resources, and checks declared ESM entrypoints
without loading dependency code. Import-only exports remain valid; absent
entrypoints block initialization. It does not use consumer source or `NODE_PATH`,
and initialization does not install dependencies in the global package.

Package changes cannot silently reinterpret active consumer artifacts. A
functional bundle-owned current-v1 repair must bind exact preimages, source,
authorization and current versions, apply atomic changes with recovery, and
repair configuration, initialization, selector and generated instruction
pointers before retiring the former consumer bundle. Existing consumer v10
and unrelated files remain until the replacement is verified. Prior tasks
are preserved as inactive provenance; new work does not inherit their rights.

## Development task packet text screening

The admitted task objective projects the human description or title into one
line. CR, LF and tab become spaces in that projection. Preserve the original
WorkItem and its digest. Other control characters, sensitive values and length
limits remain subject to the existing packet validator.

The public `buildDevelopmentTaskPacket` boundary screens free-text packet fields
and string-list values before constructing `DevelopmentTaskPacket/v1`. It
rejects explicit credential assignments and formats, including passwords,
tokens and API keys, authorization and cookie credentials, client secrets,
private-key material, bearer values, compact JWTs, cloud signature credentials and
URL user-info credentials. A clearly redacted placeholder remains acceptable.

Short protocol words are contextual: a bare `state`, `session`, `code`, `sig`
or `signature` label does not make ordinary prose sensitive. Text such as
“Both Source documents explicitly state: …” and labels such as `state: pending`,
`session: active`, `code: generated` and `signature: required` are valid.
Qualified OAuth/OIDC parameters, SAML response values and session identifiers
remain sensitive in their protocol context, including `state`, `code`, `nonce`,
`SAMLResponse`, session identifiers and their actual URL query values.
The same rule applies wherever text is supplied to the packet, so selecting a
different field cannot bypass it. Supporting rationale and official reference
applicability are recorded in the [packet-text screening applicability](research/agent-framework-reference-registry.md#packet-text-screening-applicability).

## Build version selection

The existing release owner selects one version for each new build operation.
Default to PATCH plus one from the last confirmed successful build. A requested
MINOR increment resets PATCH to zero. A MAJOR increment resets MINOR and PATCH
to zero. An explicit version must be valid
and higher than that baseline. The controller fixes the version before reviewed
Source publication; CI forms exactly that declared Source and version.

Successful formation and artifact publication confirm the baseline. Failed or
UNKNOWN attempts leave it unchanged and retain their pending operation. An exact
completed retry returns the existing result. A new successful build must not
reuse a completed version. Concurrent requests serialize through the existing
release owner; they do not create a second version ledger. Package metadata,
native version, archive, manifest and CI result must agree. Installation preserves
the selected version and does not create another build.

Public version occupancy is separate from the confirmed build baseline. Complete
canonical direct readback of the owned annotated tag, claim, non-draft release and
exact assets consumes that SemVer even when predecessor local assurance or
closeout failed or is UNKNOWN. `published_version_baseline` establishes version
consumption only, not CI, Code, formation, assurance or Runtime PASS. The explicit
Source-only `--prepare-after-publication OP BASE_COMMIT` selects the default
next PATCH via the existing intent and CAS. It stores the committed Source
recipe with the manifest beforeimage, version-only afterimage and expected
final Source digest. The base commit must descend from the verified publication
commit. Preparation leaves the working manifest intact and preserves the
predecessor journal, evidence and debt. The successor's native pair requires
the intact preparation receipt and recipe. The final commit must descend from
the base and match the expected Source and manifest afterimage.
New release CI gates remain unchanged. User JSON receipts confer no authority;
this route creates no new ledger or database initialization.

The release owner persists the actual CI terminal result and selected published
artifact against the current request. It then closes that operation or records
its exact failed or UNKNOWN state under the existing release locks and CAS.
An acknowledged completion has one durable result and one confirmed-version
pointer. Lost acknowledgement retries return that result without another build.
An observed failed CI conclusion is a failure, not an unknown outcome.

Ordinary selection reads only the current operation and confirmed build
baseline. It does not enumerate earlier request directories or query their
runs. A historical unresolved operation uses a separate supported recovery
command once; its retained history does not become a routine build gate.
Recovery preserves previous requests, results, FAIL and UNKNOWN evidence.

The version has the normal MAJOR.MINOR.PATCH form defined by
[Semantic Versioning](https://semver.org/). This product uses automatic PATCH
increments by human policy; a version number alone grants no qualification or
Runtime acceptance.

### GitHub publication in the native workflow

One Linux producer also forms the pinned Bun SDK package. It places the
archive and the SDK receipt inside its existing internal producer ZIP. The
receipt binds the exact archive and normalized package manifest to the
Linux request, Source commit, run, attempt, version, and operation.
The publisher validates both SDK members before the first publication
write. The public asset set contains the two standalone distributions.

The canonical pair intake consumes the verified producer ZIPs. After all
provider observations agree, the release owner records the SDK archive and
its receipt under the release and operation locks, then atomically records
the packed journal beforeimage before native retarget. Exact reread returns
the retained result after a lost acknowledgement. A changed request,
archive, or journal leaves any partial effect fenced for inspection.

The existing release owner selects the version and issues the exact operation's
Linux and Windows requests before dispatch. The native delivery workflow remains
the single workflow. Build-only dispatch retains its existing behavior. Explicit
`publish: true` requires both native producers and gives `contents: write` only
to its publisher job; publication runs serialize under one concurrency group.

Native pair issuance takes the full Git commit SHA and derives the Source
binding from the maintained inventory of committed bytes. Release admission
binds the commit, package version, Source digest and both request identities
before creating either request. Exact retry reuses that selection and verifies
the retained request bytes. Existing requests without a matching selection
remain fenced. The commit and digest must match the selected CI checkout.

The publisher checks the actual completed successful native jobs and required
steps, exact Source/workflow, producer run attempt, artifact identity and creation
interval, transport digest, candidate, manifest, archive and executable bytes.
Publication additionally requires exactly one completed successful dedicated Linux
release-assurance job before Linux native starts in the same original run attempt
and Source/workflow. Its step is unconditional and has no continue-on-error.
One fixed maintained profile has version, digest and native-platform eligibility;
it includes full current pinned typecheck/lint and nonempty maintained release,
producer, publication, installer, native-process and causal-safety tests. Scope
is not caller-selected. Real JUnit and process/output closure are required.
`VidaCIPublicationAssurance/v1` binds profile, operation, request, version,
Source, run, attempt and test proof, distinct from historical numeric receipts;
it invents no archive hash or whole-workflow completion. Recovery revalidates this
requirement for the original Linux artifact before any artifact ZIP redirect,
storage read or publication write. Positive provider job evidence binds unique
job ID, original run/attempt, Source/workflow digest and finite ordered intervals.
The actual successful bound job is the scoped admission authority. The retained
receipt and JUnit are audit evidence, not a second admission proof.
Only a literal empty provider step inventory permits native job-scoped evidence;
nonempty missing, failed, skipped or malformed required steps remain denials.
Native phase receipts and all candidate/manifest/archive/executable byte checks
remain mandatory before asset use or publication writes. Job-scoped evidence
does not fabricate unavailable step records. Build-only dispatch skips the assurance
job explicitly; Windows native formation may run in parallel with assurance.
Both targets must bind the selected operation, Source and version. Producer proof
has no whole-workflow completion claim. The existing completed-workflow observer
still requires actual workflow completion and success before its own receipt and
local release-operation closeout.

An explicit diagnostic-only dispatch in this same workflow requires publication
disabled and performs no native formation. Its selected CLI observation retains
Source/run/request/version, process and profile evidence separately from the
quality and native producer receipts. Diagnostic success grants no publication,
installation or Runtime-acceptance evidence; publication retains the complete
release assurance and native pair requirements above.

One immutable annotated version tag binds the operation, exact requests, original
producer run/attempt/artifacts and public asset name/size/hash inventory. Its
commit must be the selected published Source. A draft body binds that claim's
digest. Recovery reads these remote objects before any missing effect and reuses
the original producer artifacts. It adopts only one matching release and complete
matching assets. It never overwrites a tag, release body or asset, deletes an
asset, or invents no-effect proof. Foreign, mismatched, starter or uncertain
objects remain fenced for explicit reconciliation. A fully matching published
retry performs no remote writes.

If a newly created draft passes direct ID and metadata checks while its list
entry is absent, the publisher repeats the list read with up to 60 seconds
of cumulative delay. It requires a unique match and rechecks the annotated
tag before uploading assets. A missing entry after the final read or a
conflicting observation stops before uploads.

Public assets are the native executable and unchanged target-qualified manifest
for each platform, the installer's exact platform checksum file, the maintained
PowerShell and Bash installers, and producer provenance. Publication requires an
exact complete asset inventory and byte readback. A public release is delivery
evidence, not an installed runtime or attributable user Runtime acceptance.

After publication, the same workflow downloads the published Bash installer into
a fresh Linux consumer home. It checks the installer bytes against the verified
publisher output, runs with Bun/Node/jq commands blocked, and records installation,
version/help and executable digest evidence. This is external technical delivery
verification. Failure leaves the already-published immutable release intact and
requires recovery or a later PATCH; it grants no user Runtime acceptance.

Native Windows Source push uses the maintained no-link development profile:
pinned tools, full current typecheck/lint, nonempty declared release/native tests,
observed terminal capture and existing HEAD/index/lock guards. It creates no
symlinks and needs no Developer Mode. A Windows Source push can precede CI release
assurance. Linux also pushes reviewed Source after current Source checks, before CI
assurance. The Windows profile does not claim full
coverage or CRAP, alter filesystem path/reparse denials, or replace other required
task assurance and user Runtime acceptance.

Full coverage, frozen CRAP and mutation remain separate maintained development
tasks with their existing frozen budgets and 100 targets where applicable. They
are not new numeric barriers to this technical release or installation. Preserve
historical GAP, FAIL and UNKNOWN; the release profile claims no global coverage.

### Windows Source producer custody

Windows x64 Source tooling uses one native Job Object adapter for owned process
groups. It creates the process suspended with JOB_LIST assignment and only the
declared inherited stdio handles, verifies membership and retained-handle identity,
then resumes it. The adapter records actual creation/exit FILETIMEs and Job process
counts. Group closure requires an observed zero active-process count; PID absence
or a successful direct-child exit cannot substitute for it.

Existing command, output hashing, retention, deadlines and cleanup bounds remain
with the command owner. A normal leader exit with surviving descendants remains
non-successful after cleanup. Errors after process creation retain non-null
custody, including cleanup errors; unsupported native FD3 rejects before launch.
This route does not establish hostile-process isolation or close prior UNKNOWN
observations. Its native qualification and campaign limits belong to TESTING.

## Source development controller

The bundle-owned development-controller seam provides prepare, inspect, verify
and controlled execution for this Source repository, whose target has no active
runtime selector. Construction rejects a target with an active selector; existing
selected-root containment remains unchanged. General consumer controller mode is
outside this contract. An immutable qualified current-candidate package root
outside the editable target supplies actual runtime modules, while the target's
logical `runtime.bundle` remains `packages/agent`. This is explicit execution-
package selection, not a target worktree, alias, installed predecessor fallback,
FIFO bypass, global PATH change or production selector activation.

Existing current-v1 bindings already separate target `source_revision` from
controller `runtime_code_digest` and code paths. Preserve repository/project
identity, original human-request attribution, exact target scopes, Host/Work
state, authorization, leases and CAS without adding schema fields or WorkGroup
identity. Expected authorized target edits continue the same attempt through the
unchanged controller and invalidate only proof bound to changed target bytes.

Prepare constructs a candidate controller and operational qualification metadata;
inspect reports actual construction/readiness without granting authority. Verify
requires pinned current SDK exports, dependencies, native/resource integrity and
actual isolated initialization, scope, admission and an own-target bin-addition
report regression before readiness. Controlled execution revalidates those
bindings and rejects controller drift, wrong package identity, pin or dependencies.
A copied tree alone is not qualification. Internally computed bindings travel
through supported operations; callers do not manually compute/replay hashes.
Persisted `ready` metadata must retain a passing qualification for the exact
current package binding. Inspection and controlled execution reject missing,
non-passing or differently bound qualifications before issuing a child.
Qualification metadata cannot grant human approval, a lease, delivery or Runtime
acceptance. Outside-scope authorization denies undeclared writes; this does not
promise physical filesystem isolation or detection of arbitrary unrelated edits.
Public controller output presents compact status, typed identity and next action.
The complete inventory remains in the private manifest and exported API. Parent
verification checks the complete package before and after the child qualification;
the child returns the supplied exact binding without duplicate inventory walks.
Opt-in bounded stage markers expose install and snapshot elapsed time. These
changes do not claim a speed improvement without comparable measurement.
No current controller or successful qualification is inferred from this contract.
An explicitly owner-authorized native Source bootstrap may use the checked-in
lifecycle fallback for bounded causal fixes when an absent installed runtime or
stale controller circularly blocks repair. Record user intent, exact files,
current Source binding, focused checks and independent review. Do not fabricate
Source grants or CLI execution. Preserve consumer/host grants, CAS, active
selector, UNKNOWN-operation guards and old controller reservations. Fresh
controller qualification is required for its controlled execution, not every edit.

The repository owner's one-time 2026-10-30 bootstrap authorization permits Root
to integrate only the causal repair in `bin/local-release-artifacts.ts`,
`tooling/development-controller-qualification.ts`,
`tests/release-source-inventory.test.ts`, explicit consumed-entry registration
in `knip.config.ts`, this exception and its
[lifecycle counterpart](../instructions/development-lifecycle.md).
Root obtains independent plan and diff review and completes focused checks
before forming a fresh current-source candidate. Its controller, writable
fixture, dependencies and receipts must be physically separate from the retained
controller `C:/project/vida-controller-bootstrap-20261030`; observation
`a1bb2f49-65f5-4721-b4e7-f504f8673e22`, its UNKNOWN and reservation remain untouched.
The current target supplies read-only input binding. This authorizes no old
resource reuse, alternate observations of the old controller, or retry of its
possible effects. Qualification performs no release publication or installation.
Actual fresh immutable-candidate qualification is required before ordinary
controlled Source work resumes. Copied predecessors, manual-ready state,
inferred no-effect and reconstructed absent release journals remain forbidden;
installation does not establish Runtime acceptance.

The observed pre-push documentation-capture blocker additionally scopes
`tests/contained-controller-fixture.ts`, `tooling/bun-coverage-evidence.ts`,
`tests/quality-input-projections.test.ts` and `TESTING.md` to this repair.
The fixture uses fixed generated configuration and only its actual package
resources; capture follows those reads. File, aggregate, path and timing bounds,
integrity checks and UNKNOWN retention remain unchanged.
The same packet may restore only the executable Git mode of
`.githooks/pre-push`, whose current reviewed script runs during native Linux pushes.

Each controller child runs under one exclusive compound reservation at
`<controllerRoot>/observations/`. The controller retains the exact executable
and arguments, parent and child working directories, pinned runtime context,
start and end times, terminal status, signal or spawn error, and the complete
stdout and stderr bytes before returning, summarizing or throwing. These records
are sensitive controller-owned operator evidence: the environment map and its
values are not persisted, but captured arguments, paths or streams may contain
sensitive text. The portable core does not define or enforce the host's
filesystem authorization policy and makes no OS-principal confidentiality
guarantee. The public CLI keeps its existing bounded, redacted diagnostics. The
immutable qualification's three declared repair children are nested under the
active parent reservation. The parent completes only after every declared child
has a complete retained receipt. Completed observations remain after
qualification-fixture cleanup. An incomplete or `UNKNOWN` child outcome, a
collision, or failed receipt persistence retains the exclusive reservation
across process restart and blocks every independent child launch. There is no
implicit retry, alternate observation root or cleanup path; the existing
lifecycle must establish a supported disposition. Controller and qualification
child timeout and output bounds remain unchanged. These receipts are Source
evidence and grant no admission, authorization, delivery, installation or
Runtime acceptance.

Initial controller-root inspection has a separate fail-closed diagnostic. If only
the first `canonicalDirectory(controllerRoot)` call throws a typed `ENOENT`, the
inspector retains the original filesystem error on `cause` and reports
`Development controller root is unavailable.` The public CLI keeps its blocked
`GAP-DEVELOPMENT-CONTROLLER-001` envelope and does not emit the filesystem path.
This applies to absent and dangling roots; it does not create or recover a
controller or grant execution rights. Later missing `controller.json`, malformed
metadata, permission failures and other non-ENOENT errors retain their existing
outcomes.

### Adding the Source prewriter on an initialized Host

`configure plan --project-root ABS --prewriter-target REL --operation
prewriter-config-ID --actor ACTOR --instruction-ref REF` binds an authored
target to the accepted current v1 YAML, workspace, runtime, Host state and
initialization receipt. The target must add exactly the maintained planner
and security reviewer roles, preparation contract and prewriter stage before
development in all four supported workflows. Changes to profiles, unrelated
settings, partial additions and adoption of an already changed baseline are
refused.

`configure apply` and `configure resume` take `--project-root ABS`,
`--prewriter-operation prewriter-config-ID` and `--approve-plan SHA256`.
The digest approves only that frozen operation. Under the Host maintenance
fence, compare and swap the YAML and then the receipt. Record completion
before release. An exact retry with the same released fence and afterimages
returns the applied result. The standard `ConfigRebindOperation/v1` record
can prove this configuration edge to the continuation reader. The update
does not resume Work or grant a Source write.

### Profile changes on an initialized Host

`configure plan --project-root ABS --profile-target REL --operation
profile-config-ID --actor ACTOR --instruction-ref REF` accepts a unified v1
target that changes only `model` and `reasoning` on the executor and focused
correctness and requirements reviewer profiles, and `reasoning` on the architect
profile. The plan writes an operation
record with the exact target and accepted baseline, initialization receipt,
runtime identity, and quiescent Host snapshot. The active YAML bytes captured
for the plan must match the validated configuration's source digest. A
baseline that cannot round-trip through UTF-8 is refused before a plan is
stored. The returned `plan_digest`
binds approval. With `--profile-baseline REL` and `--profile-target
agent-runtime.config.v1.yaml`, the plan binds already authored root YAML to
the retained accepted baseline and authorizes a receipt-only adoption.

`configure apply` and `configure resume` take `--project-root ABS`,
`--profile-operation profile-config-ID` and `--approve-plan SHA256`. The
existing rebind owner acquires its typed Host maintenance fence after
rechecking the operation and underlying state. It publishes target YAML by
CAS when necessary and then updates the initialization receipt. It records
the applied phase before releasing maintenance. The operation resumes from
the observed prefix, with the exact released fence and both afterimages
required for acknowledgement after release. Old Work and Journal bindings
remain historical. Active leases, unresolved effects and drift block a new
profile application.

The planned runtime identity binds the selected runtime or the executing
native standalone package for a consumer initialized without a selector.
Source execution binds the local Agent workspace and complete executable
inventory. Pending initialization or configuration blocks profile rebind.
Clean initialization checks Host maintenance under its exclusive storage
admission before publishing pending intent. A held fence prevents publication
so the current operation can resume without a competing pending owner.

The frozen global-state digest includes each checked row's scalar metadata and
the SHA-256 digest of its exact stored payload bytes. Row parsing, integrity and
quiescence checks still run before aggregation; the aggregate omits duplicate
parsed values and raw payload text while preserving deterministic row order.

## Terminal observations and exact owner release

`run --release-terminal-owner true --mode inspect|apply` accepts a
`TerminalOwnerReleaseRequest/v1` of kind `completed_source_workflow` for
an exact expired execution-only owner. The persisted successful Journal must
contain the accepted writer, passing configured validation and test, and
the terminal delivery observation. The existing receipt must still bind the
supplied baseline. Current unified YAML may differ only by the executor model.
Inspection binds the original native session, exact ticket and claim, current
Work/Ledger/Journal and maintenance versions, config bytes, receipt and
executing runtime. Apply rechecks that evidence before releasing the exact
owner. Exact repeats observe the prior release. The Journal, workflow phase,
and acceptance retain their original records.

Task outcome, effect certainty and lease ownership are independent. A known
terminal partial Source invocation may be captured as `reported_failed` and its
Host invocation completed with that same failed observation. One Host transaction
settles the exact matching local source approval, updates only the matching
issued Journal observation, records the candidate and release receipt, then
releases only the old owner's ticket, claim and lease. It preserves lifecycle
phase, assurance, original issue, configured stage/index, generation and
immutable history. This is neither task success, no-effect proof, acceptance nor
a new grant. Unknown or still running writer effects require reconciliation;
expiry alone never proves a terminal outcome. Cooperative local native evidence
is consistency evidence, not a cryptographic authentication or physical
isolation claim.

For a public session `--report`, delivery proposal validation and instruction
preparation apply only to `reported_complete`. A terminal `reported_failed`
delivery observation uses the ordinary observation and CAS path, persists the
blocked Journal result, and grants no delivery instruction, authority or
acceptance.

Explicit continuation may release the exact expired predecessor owner when its
only current issue is a persisted failed delivery preparation and its preceding
Source result, validators and tester succeeded. The release binds the original
work, configuration and issue identities, the evolved Journal and current
Work, Ledger and maintenance versions. It preserves the Journal, assurance,
lifecycle phase and later queued rights. Successor admission still checks its
own scope and authority.

Legacy `UnverifiedSourceSnapshot/v1` candidates retain their
`StoppedSourceCaptureReceipt/v1` encoding. New stopped-source candidates may use
the separately versioned `StoppedSourceCandidatePresence/v1` shape with exact
`{path,presence,sha256,size}` entries. Present entries bind lowercase SHA-256
and safe nonnegative byte size; absent entries use null digest and size. The
original Source snapshot supplies the exact unique path set and prior presence
and content. The public route rechecks the complete candidate with the existing
safe declared-source observer; absent paths are not read as files, and unsafe
paths or reader errors deny. Presence candidates persist
`StoppedSourceCaptureReceipt/v2`; same-version retries require exact candidate,
request and released lineage, while altered or cross-version retries deny.
Retired-source capture remains separately versioned and v1-only.

The distinct `StoppedSourceDriftCandidate/v1` variant records a complete
presence-aware current inventory, the complete original terminal per-path
presence/hash/size snapshot and actor/coauthor inventory,
the Source I/O end, and one immutable event reference for every changed readonly
path. Each event binds original, terminal and current presence/hash/size and must
be ordered after Source I/O ended. The original writer's changed paths must stay
inside its issued implementation paths and exactly match its observation.
Current owned bytes/presence must equal the terminal snapshot, including paths
already listed as changed. Terminal readonly entries must match the original
scope before separately proved later events;
readonly evidence must exactly cover the remaining candidate diff. Missing,
ambiguous, out-of-scope or uncertain evidence refuses before writes. Existing
byte-v1 and presence-v2 inventories retain their own formats and semantics.
Existing independent manifest reviews bind the full drift candidate by request
digest. These are cooperative Root observations, not cryptographic provider
attestations.

The public `run --capture-stopped-source true` surface has explicit inspect,
plan, apply and resume modes. An exact approved manifest binds the original
owner/work/attempt/issue/reservation, terminal observation and complete
candidate presence/content image. Commit rechecks these bindings and current CAS
atomically. Exact retry tolerates
unrelated disjoint coordination, but denies dependent work/journal changes or a
new overlapping grant even if that later grant has been released. Original
expiry remains in recovery evidence; ordinary released-ticket normalization does
not extend the old lease. Capture allocates no successor rights.

The same capture can settle an already recorded `reported_failed` Source
observation whose original Host attempt is uncertain with a null result. It
requires the exact stored observation, separately verified terminal evidence,
and a complete `StoppedSourceDriftCandidate/v1` inventory whose terminal and
current bytes and presence match the original scope. The writer and external
change sets must both be empty. Settlement preserves the existing Journal bytes
and version and records that version for exact retries.

The public `run --capture-historical-terminal-synthesis true` route handles an
exact `synthesize_task` issue whose terminal body was produced but whose report
was denied and whose original Journal observation is still null. `inspect` is
read-only. It checks the retained body, follow-up input, denied report and the
complete parsed report body against the native observation, plus the original
issue, current configured context, Host ownership, engine state and exactly two
admitted predecessor results. The configured target stage must be a readonly
synthesize_task that produces ResearchSynthesis/v1; later readers rebuild the
two admitted predecessor identities and digests from the original Journal and
canonical records before accepting the receipt as a frozen candidate. The apply
call consumes the exact inspected bindings and rechecks Work, Ledger, Journal,
maintenance and original-owner FIFO state. One immediate Host SQLite transaction
stores an immutable receipt with the exact body bytes and provenance, releases
only that owner's exact ticket, claim and lease, preserves same-owner queued
tickets and prior ledger operations, and rejects unrelated proposed ledger
changes. It leaves the Journal and engine snapshot unchanged. The result is
known_terminal_unaccepted; the task remains unfinished. It grants no acceptance,
execution rights, Source authority or new lease. A retry returns only the
matching receipt after the Host verifies the current post-release Work/Ledger and
unchanged Journal; that check performs no write. Changed evidence or dependent
state denies. Resume requires that same exact prior receipt. Bounds, strict UTF-8,
original report denial, predecessor identity and current CAS checks apply before
the Host effect.

An apply call has a trusted-caller precondition: the current active session or
controller must still retain attributable human authorization for this exact
work, attempt and action. If that caller evidence is missing or lost, stop
before the Host effect. The installed CLI checks caller-provided handles,
pointers, inspected bindings and Host consistency; those values and checks do
not authenticate the human or grant authorization. A recovery review remains
read-only and is not authorization to capture or release the owner. The current
userRequestPointer identifies the current human intent and supplies the
release decision pointer. Separately, inspection binds
original_operation_reference to attribution.pointer in the exact accepted
scope bytes and binds those bytes themselves. The historical reference is
traceability evidence only; it is not caller identity or authority.

### Read-only dispatch repair after paused owner release

Repair preparation reads one coherent Host Work/Ledger/Journal snapshot through
the maintained Host reader. It creates no nested SQLite transaction. New
`ReadOnlyDispatchRepairPlan/v2` plans bind the snapshot versions, maintenance
generation, current configuration, scoped Source, original issue and exact
released owner. The ticket, claim and release must agree on work, thread,
generation, resources and Source provenance; the claim/release revision interval
must be valid and no later operation may reuse that ticket. Like the base route,
this family is Source-only (logical bundle `packages/agent`); consumer roots
refuse at the historical-baseline gate.

Apply uses one immediate Host transaction under the producer fence. It rechecks
the maintenance generation and all snapshot versions, then rebuilds the exact
plan from current configuration, Source and activation history before recording
an immutable idempotent repair row. It preserves the original Work, Ledger and
Journal bytes and original UNKNOWN issue; the row grants no replay or execution
rights. A conflicting payload or changed dependent input denies without
publication. Replacement activation rechecks its paused owner, retained issue,
versions and current generation before any effect. Persisted v1 reader
compatibility remains explicit; newly prepared or applied plans require v2.
An attributable active caller still owns authorization for this exact repair.

### Partial Source accounting after owner retirement

The distinct `run --capture-retired-source true` route uses
`RetiredSourceCapture/v1` inputs and receipts. The active stopped-source route
and its strict contracts remain unchanged. This route requires suspended Work
with no lease, its exact prior retirement operation and released original
ticket/claim, the original still-pending issue/reservation, an uncertain Host
attempt with null result, and its stored `commit_unknown` approval.

The trusted session retains the actual interrupted turn and original issue
mapping. All observed commands must be terminal; no Source writer may remain
active. An interrupted turn needs its attributable tool/turn records, not an
invented final message. The operator and original actor remain distinct.
`RetiredSourceTurnRead/v1` carries portable retained thread/turn records. A
Codex read export is one optional input adapter; it does not require Codex,
Desktop, a particular host or an external attestation. A historical child-agent
read does not establish the current operator's custody of the observed result.
Account for original mutation commands, referenced patches and file-change
events at the path level. Account for every later overlapping grant or
correction with its recorded terminal result. Order grants by ledger sequence
or revision, including tickets queued before retirement and granted afterward.
Missing attribution or unresolved competing effects deny application. Observed
original changes and later authorized corrections remain separate. This failed
result accounting does not require reconstruction of each historical file edit.
The current candidate snapshot describes an unverified scope, not attribution
of every current delta to the original actor.

One existing Host transaction follows
[SQLite transaction semantics](https://www.sqlite.org/lang_transaction.html).
It rechecks Work/Journal/Ledger/maintenance CAS,
records only `reported_failed` for the original issue, completes that Host
invocation, and applies only its matching approval. It preserves the retired
ownership, suspended Work, original scope, historical failures and attempt.
No new lease, Source rights, execution, retry or Runtime acceptance is granted.
Exact retries are idempotent; dependent writes and changed evidence deny retry.

Required development regressions cover missing/foreign terminal evidence,
wrong owner/issue/retirement, stale CAS, incomplete effect attribution,
overlapping active or unresolved writers, preserved later corrections, atomic
rollback and exact restart retry. The installed lifecycle owns final task
assurance and the whole-system checkpoint before live accounting. This is a
specified repair; installed availability and actual settlement need evidence.

`run --release-completed-readonly true` releases an exact completed readonly
owner without retroactive Source authorization. Accepted observations must match
the original engine, issue, configured read-only tools and bounded configured
egress hosts. A wholly unissued downstream wave is inert only with no issue,
observation, reservation, activation or normalization. Release never executes
that wave. Unknown/unbounded egress and issued writer effects deny this route.
The release decision uses the stored binding as provenance; current Source-file
or installed-package byte drift alone does not prevent relinquishing that old
readonly owner. Current configuration, original-engine completion evidence,
owner identity and Work/Ledger/Journal CAS checks still apply. Release changes
no source outcome, grants no write rights and establishes no Runtime acceptance.
Fresh writer execution requires ordinary FIFO ownership and current authority.

The suspended engine frontier may also be the exact read-only wave whose final
native observations were committed to the Host journal before engine advance
stopped. Release requires a complete one-to-one match between every original
frontier request and its uniquely issued, `reported_complete` journal observation,
including issue identity, full request binding and output digest. Successful
engine-prefix waves retain their existing completion proof. A wholly inert
frontier and a wholly observed frontier are distinct cases; mixed, missing,
duplicate, failed, unobserved or writer-bound frontier items deny release.
Disposing this owner never consumes the observation in the engine, advances a
wave, turns a preparation GAP into a pass, renews an expired lease or closes the
task. Inspect uses existing-file read-only storage without schema initialization;
plan/apply/resume retain their exact frozen-request, owner, FIFO and CAS checks.

`run --retire-interrupted-source-owner true` provides `inspect` and `apply` for
one exact started Source writer whose provider result is unknown. Inspection
takes the target identity and attempt and the current owner's cooperative
`--native-session-handle`. It derives the unique pending Source issue, stored
approval and Work/Ledger/Journal/maintenance versions from the configured Host.
Apply consumes that returned projection, an owner decision pointer and
cooperative interruption evidence. It requires the handle to match the stored
intake, original lease and Source owner; no second active work, live lease,
execution capability or current Source/package byte equality is required.
Current configuration, project identity, original approval and CAS remain
checked. This narrow operation cannot issue Source writes or create leases.
The persisted owner and delegated Source writer are distinct identities: the
parent owner can remain active while the observed child is interrupted. The
owner decision explicitly correlates the held scope with that child without
inventing an original tool-call binding. The evidence records the source
thread as interrupted, references the actual `read_thread` and `list_agents`
observations, and lists no active Source writer IDs. These references are
cooperative evidence, not API attestation or proof of process-level
quiescence.

Apply performs one HostState transaction that marks only the exact started
attempt uncertain with a null result, releases only its Source ticket and
claim, and suspends that owner. It preserves the journal and `commit_unknown`
approval. It does not create a Source observation, no-effect proof, replay
right, new generation, source-write authority or acceptance. Exact retries are
operation-bound; active overlapping owners and earlier FIFO waiters deny
retirement. A retained exact apply request supports lost-acknowledgement retry;
changed requests or conflicting later ownership are rejected. The unknown effect remains unresolved, and late results stay
fenced from the released owner.

The dedicated retirement transaction validates its exact retained-owner
preimage through a transient progress view while persisting the actual released
ticket/claim and suspended Work afterimage. Ordinary unresolved-attempt ownership
validation remains unchanged and grants no release authority.

A known-terminal VERIFY failure may use the existing forward runtime-code rebind
under an explicit owner correction basis, exact attempt/live lease/CAS and verified
installed-package lineage. Preserve the original failed journal and Mastra snapshot;
then issue an explicit corrective generation through the existing Host operation.
Rebind retains VERIFY, the unchanged source seal and its implementation reference,
and the current correction/review counts so that explicit authorization can still
validate the failed source. Other generation- or fingerprint-bound proof is retired.
The explicit corrective transition alone retires that source implementation proof,
clears the seal and advances both counts once; rebind grants no corrective execution.
The original INTAKE rebind and unknown-effect guards remain separate. Only current
runtime-bound evidence can support delivery; correction retires stale proof through
the lifecycle's existing invalidation rules. No automatic retry, acceptance or
configured assignment-index reinterpretation follows a runtime rebind.

## Local release workflow

After authorized source corrections, the orchestrating session forms exact
local native target assets and separately maintained npm/SDK artifacts through
the repository-owned release workflow. This is an authorized delivery effect, not user Runtime
acceptance. The initial package version is `0.1.0`. A verified successful CI
build advances the baseline for the next new build. Each new build selects the
next patch by default; the caller can request minor, major or a higher exact
version. A failed or unknown build does not advance that baseline. Recovery of
the same pending operation retains its operation and version, including after
formation; it does not allocate another version. Installation has its own outcome
and does not repeat version selection. A new delivery follows the existing
supported disposition of its predecessor. Durable publication state is project-owned under
`.agent/work/agent-local-release`, independently of scratch archive retention.
An explicitly authorized independent successor may replace the first-baseline
pending pointer only when the caller identifies the exact uninstalled
`awaiting_assurance` predecessor, its pointer and journal bytes match, its
preparation receipt records the immediately preceding patch baseline, and no
successful or formed baseline exists. This route excludes initialized service
custody. Admission and any existing operation lock guard the transition. The cooperative owner first observes that no local
predecessor producer is live. The successor uses a new operation and request
identity at the same candidate version, with separately keyed CI cache. The
predecessor journal, preparation and request evidence remain in custody and its
UNKNOWN effects are not resolved. Old requests are not replayed. The new
attempt must meet all ordinary Source, build, publication and assurance gates.

For a committed preparation after publication, an explicitly authorized
independent successor may select an exact, already-versioned descendant commit
at the same candidate version. The current pointer and its journal must match
the exact prepared state. Its operation directory retains only the preparation,
recipe, baseline witness and journal. Worker, request, archive or other effect
custody, and local formation or success at the same or a newer version, block
replacement. The published baseline journal and the superseded preparation
digest bind the new preparation. Recovery rechecks both before publishing the
pointer. The successor has a new operation identity and retains the prior
journal and recipe byte for byte. An exact retry returns the same successor.
Both native requests still require selection and qualification of the new
Source through the existing delivery owner.

GitHub native delivery admits the selected dispatch on `main` only when the
legacy repository switch is the literal `false` and the current approval binds
the dispatch mode, committed Source and exact request bytes. The CI owners
validate the request identities against those captured bytes before release effects.
Each CI entry point enforces its authorized role. A matching dispatch can be
retried under the existing producer and publisher custody checks. Replacement
of an issued predecessor still requires independently verified provider fencing
and reconciliation of earlier runs and publication objects.

Read-only retirement inspection for an issued committed native pair binds
its preparation and request digests to a current GitHub observation. The
observation requires an active, no-bypass creation restriction on the
predecessor's exact tag, disabled legacy and current dispatch, a terminal
workflow census, and absent tag and release objects for the predecessor and
the proposed next patch. Its historical outcome remains `UNKNOWN`.
Explicit retirement prepares the next patch above the issued version. It
uses the reviewed, already-versioned commit descended from the verified
published Source. The release owner reuses the retained publication proof
and confirms the annotated tag and claim. It captures the exact old journal
and requests, observes the current GitHub fence, and rechecks the local
capture under release admission before advancing the pending pointer.

The preparation intent binds the retired operation, pair digest, ruleset,
and exact beforeimages. Initial apply and interrupted resume use the same
command with fresh GitHub observation. The protected path supports exact
acknowledgement retry after the pointer advances. Ordinary resume refuses a
direct retirement intent without current authority. Later unissued
corrections retain the version floor and use ordinary exact resume. Preserve
the predecessor's journal and request bytes, and keep the old tag
restriction in force through successor publication.

The pending, per-operation and successful receipts use the strict current
`VidaLocalReleaseState/v1` contract: package version, operation identity and
status are required; worker PID, timing, source/archive bindings, exact npm
metadata, installation-start marker and verified installed locations are
phase-specific evidence. Unknown fields and other schema identities are
rejected. Removing scratch output preserves uncertain effects in the durable
per-operation journal and cannot authorize replay.

The explicit repository-owned same-version system-update preparation preserves
the current successful manifest version and manifest bytes, allocating a distinct
operation after a completed update. The normal release allocator still advances
the next patch. Both use the same immediate admission exclusion and strict
current-v1 release state; no extra artifact field or alternate ledger selects the
mode. Same-version preflight validates successful pointer/journal identity,
version and successful status before allocator metadata effects. Pending pointer
and journal identities/versions must match, while their statuses may differ.
An unfinished matching update returns its actual journal status/install_started
without rewriting either record. An outstanding patch, missing/mismatched
baseline or unsupported manifest rejects without rewriting those artifacts.
The sole reconciliation exception is an exact completed pending installation:
existing archive and installed-tree proof must match before repairing its success
pointer; the baseline is re-read and validated before new allocation.

Preparation stores one `VidaReleasePreparation/v1` intent before changing the
manifest, disposition receipt or release pointers. It contains the selected
operation/version and exact before/after images for those targets. The existing
preparation entry resumes that intent under admission exclusion. It accepts
only each recorded beforeimage or afterimage; a third state preserves the
intent and stops without overwrite or worker launch. The journal precedes the
pending pointer. After every afterimage matches, the intent is atomically moved
into its operation as `preparation.json`. Its manifest beforeimage identifies
the same minor/major retry after a lost response; the current journal supplies
the returned status. A different override still requires supported disposition.
Other release admission and repair operations wait for preparation to settle.
The bundle's `reconcile-artifacts --kind release-preparation --mode resume
--project-root ROOT` resumes only the exact pending intent. It does not select
a version, start a worker or establish a confirmed version baseline.
Same-version preparation preserves manifest bytes. Process-interruption
recovery does not imply platform power-loss durability.

Preparation metadata is not installed proof; version equality never replaces exact payload,
archive, operation, current assurance or installed postchecks.

Candidate preparation settles version and ownership before assurance. Applicable
actual test outcomes bind their relevant executable inputs, allowing reuse when
those inputs remain current. Each final target payload is formed once and
identified by structured exact artifact metadata; SDK library archive formation
uses prepack. A pending operation retains its candidate identity while its
distribution implementation and qualification are reconciled. The final exact
target archive is formed once, then the authorized Source commit/push order runs.
Three actual fresh history-isolated blind reviews, reverse validation and
current public documentation CLEAR bind the sealed source and that same archive
before installation. The local maintainer adapter
verifies consistency and currentness; the orchestrating session verifies native
review provenance. Local JSON grants neither cryptographic tool-origin proof
nor physical filesystem isolation. No caller skip or approval boolean bypasses
the required joins.

### Same-operation native retarget

The packaged `reconcile-artifacts --kind release-retarget` command owns fixed
`inspect`, `plan`, `apply` and `resume` operations for one existing uninstalled
release. An isolated conversation/controller establishes the human directive;
the CLI validates its frozen attribution and state consistency. No host,
Desktop, provider or credential issuer selects that authority.

Only an original `awaiting_assurance` SDK operation without `install_started`
is eligible. Preserve its operation/version, pending pointer and successful
pointer bytes or absence. Preserve every other current-v1 release field; only
`pack_metadata`, `source_binding` and `tarball_sha256` may change. PID is retained
metadata, not evidence of quiescence. Admission then operation SQLite exclusion
uses the existing release database paths under either Node or embedded Bun.

The fixed Source caller `release-local --stage-native-retarget OP --candidate
RELATIVE_JSON` consumes an already formed native archive and exact metadata;
it does not compile, execute or install it. Stage the bounded archive through
the existing pinned fs-safe binary and archive APIs. Verify exact regular file
inventory, packaged Source bytes, native manifest and asset bytes. Static
staging never qualifies the executable or proves its compiled behavior.

Reserve candidate and custody directories exclusively. Root copying may
overwrite only files within that newly owned namespace. Preserve the old SDK
archive, operation receipts and referenced logs, scope/review/reverse evidence
and operational input evidence with exact seals before canonical replacement.
An incomplete existing namespace, missing staged byte/seal, changed pointer,
Source drift, busy worker or foreign/mixed effect denies without overwrite or
reconstruction. Old failed and UNKNOWN evidence remains retained.

Publish a fail-closed planning reservation under the lock pair before custody
copying. Clean planning or a lost initial phase ACK can continue the same frozen
plan only while the custody namespace is absent and candidate, Source, receipts
and pointer preimages still match. Reserve its first custody directory under the
same locks. Existing partial custody denies; missing previously staged bytes
are never reconstructed. Completed custody with a lost phase ACK can resume
only from its final valid seal, publication bytes and unchanged preimages.
Extraction, copying and byte checks run outside the lock pair. Freeze Source
bytes and physical observations in one scan; recheck those identities and exact
pointer bytes under the same lock pair before bounded publication. Known phases
are custody, archive publication, release publication and completion. A lost
phase ACK recognizes only the exact frozen pre/post images and resumes the same
plan. Pending and successful pointers are never published by retarget. This is
recoverable staged publication, not a cross-file atomicity or hostile-writer
isolation claim.

An active or missing-phase repair blocks worker reuse and qualification. A
completed repair permits ordinary status/PID progress while retaining its exact
candidate binding. It grants no qualification, new admission or installation.
Current formation provenance and artifact integrity qualify the selected package
for delivery. Development tests/reviews and user Runtime acceptance remain separate;
formation and installation do not require new seals or repeated assurance cycles.

The repository-only evidence owner is `tooling/agent/release-ci-evidence.ts`.
Its portable boundary receives an actual attributable trusted session/controller
observation and an already approved profile. It checks consistency; file JSON,
saved success, a callback boolean or Git origin does not establish origin or
authorization. No particular provider, machine, OS, Desktop or external issuer
is required for runtime authorization/recovery/assurance. Replaceable adapters
are separately qualified; target OS/CPU identifies compatibility, not human trust.

`VidaCIDeliveryRequest/v1` binds original operation/version, repository/exact
sorted projects, native target and current Source. The owner computes its opaque
request ID and exclusively creates `ci/<request-id>/request.json` under that
operation. Identical retry checks exact bytes. Partial/conflicting writes remain
UNKNOWN without overwrite. An authorized Source edit selects a new proof request
within the same operation and retains old evidence; it never reruns CI itself.
No active release/tests/retarget/Host v1 fields change.

The CI producer encodes new `VidaCIDeliveryResult/v2` records from actual
observations and formed bytes. It binds request, run/attempt, archive, native
manifest, embedded payload, executable and dependency cache evidence. Native
delivery uses the release4 Bun cache namespace to isolate earlier entries;
compatible later runs can reuse it. Before installation, the workflow validates
the primary and any matched key against the selected platform and Bun pin.
Existing cache receipts remain valid. The pinned cache action can report success after a caught cache-service warning, so the
workflow also reads the official repository cache API after restore/save. It
requires one exact key/ref row and records the cache ID, key, ref, version and
size in bytes. Cache evidence binds the restore hit or miss, matched restore key, save action
outcome and API confirmation. A hit requires a skipped save and exact matched
key; a miss permits only a full fallback key in the same Bun/platform namespace
and requires a successful save step plus the exact API row. The API row proves
that the selected cache exists after the attempt; it does not attribute creation
to this run. The workflow
uses only actions: read and makes no cache mutation. A missing or ambiguous API
row blocks formation. Retained v1 records remain readable without rewriting.
Post-upload artifact identity belongs to the controller observation, which binds
retrieved result bytes to the actual artifact;
the producer cannot know it before upload. Require native-build, native-install,
public-routes, offline-runtime, native-dependencies, state-preservation and
upgrade-recovery checks. Failed/skipped/missing/stale/UNKNOWN observations deny.
CI uses existing `build:pinned` then `prepack:pinned`; local release qualification
does not form its prerequisite candidate.

The manual Windows workflow uses tooling/agent/native-ci-delivery.ts for
native-build -> emit-build -> publication. Formation invokes no test suites.
Before a candidate or passed phase receipt, formation runs the formed EXE's
ordinary `instructions --path development-lifecycle` on the matching native
host in an owned, bounded process group with capture and a 5000 ms limit. It
checks the typed version and path and the declared payload hash. This establishes
command readiness only, not functional testing or Runtime acceptance.
The isolated frozen package lock, declared current Source, platform and version
are bound to one actual request/run/attempt. emit-build requires the successful
build receipt and unchanged archive, manifest, native and installer bytes.
It publishes the existing six formation files and a separate archive/result
metadata artifact. The current result declares only native-build; it makes no
functional-test or Runtime-acceptance claim. Current package qualification uses
this provenance/platform/integrity evidence and no separate testing ladder.

The reader accepts exactly the current native-build profile or the retained
explicit seven-check profile. Every declared check must match actual successful
observations. Historical profiles, failures and UNKNOWN remain unchanged.
Issued formation retains exclusive custody and is not automatically reissued.
The lifecycle instruction owns sequencing; this specification owns behavior.

The Windows delivery entry is `packages/agent/tooling/install-windows.ps1`.
It accepts `-Action install|update|uninstall` and an optional `-Source` with an
explicitly selected local EXE/ZIP or a direct HTTPS URL. When `-Source` is omitted,
install and update select the latest stable GitHub Release. The installer verifies
its tag, checksums, manifest, target, version and native bytes. No Node, npm or
external Bun is needed.
It uses the current user's `%LOCALAPPDATA%\Programs\vida-agent\bin\vida-agent.exe`.
ZIP input uses the standard single-disk release format: at most six flat files,
member names up to 128 bytes, directory metadata up to 64 KiB and no archive
comments or ZIP64. Preflight bounds metadata before .NET allocates entries.
ZIP input is read without general extraction. Only the exact native executable
is extracted; an included manifest binds its bytes and Windows x64 target.
Embedded URL login credentials, ambient authorization, linked paths and non-flat
ZIP members reject. Explicit HTTPS sources reject redirects. Latest-release
asset downloads allow bounded HTTPS redirects to the approved GitHub asset host.
Explicitly selected signed query URLs are allowed; their tokens remain private to
the operator.
Input and native sizes are bounded. A byte digest is not publisher authentication.

Installer actions serialize with one file lock. Update stages the candidate next
to the command and uses standard .NET File.Replace with a transient previous
file. It verifies public version and installed bytes. It runs no test suite or prerequisite probe. Conditional
rollback restores the observed previous bytes only if the target still matches
the candidate. Failure or interruption retains recovery files for inspection;
no automatic retry occurs. Success removes only installer-created staging and
previous files. A small installer-owned receipt binds the native path, bytes
and installer-added user PATH entry. Uninstall requires this matching receipt
and removes only its native file and owned PATH entry. Project data, lifecycle
state, npm shims and unrelated files are preserved. Existing legacy release
payload cleanup is a separate exact-owner delivery action; no broad deletion.

This adapter owns physical Windows delivery. It does not issue lifecycle or
Source rights or grant user Runtime acceptance. Use exact current formation
proof before delivery and actual installed byte/version/PATH proof afterward.
Do not repeat development tests, reviews or documentation assurance at either
boundary. Keep original release identity and historical failed/UNKNOWN custody.

The optional explicit downloader `downloadGitHubCIDelivery` binds the selected
successful run/attempt/workflow/repository and exact artifact to its actual job's
start/completion interval and selected published commit. It accepts only a
qualified exact HTTPS storage host redirect, with no forwarded API credential,
and reserves transport exclusively before fetching storage bytes. Stream, digest,
failed and partial observations retain the file; existing custody refuses another
download. Transport ZIP is bounded to512MiB, nested TGZ to240MiB and result JSON
to8MiB. The observer reuses the existing fs-safe archive reader and exact Source
lock bindings; unavailable or drifting optional jszip is a GAP, not an implicit
installation or alternative parser. No current v1 request/result/release/Host
schema changes. The current backlog sets dependency/tool adaptation priorities.
P0 work retains exact current qualified pins; metadata drift alone does not
block every step. Actual required runtime/reader defects and missing target
qualification still block their dependent effects. Prepared workflow pins do
not establish latest qualified dependencies or an updated installed environment.

The read-only retarget view validates sealed staged bytes and current published
archive. Installation selects its archive-owned asset, never Source `dist` or a
locally executed build verifier. CI joining checks Source once, then rechecks
frozen physical observations and request bytes after the asynchronous boundary.
The observer receives copies; its changes cannot replace the local bindings or
approved profile snapshot. Install fencing, locks and UNKNOWN custody remain.
The local assurance owner also freezes tests.json and the three lane logs,
rechecks their bytes after CI observation and rechecks physical input identities.
Identical input sets share one read; a changed operational input cannot reuse
earlier local proof even when it is outside the declared Source binding.

### Saved file identity

A physical file identity is `[device, file, size, mtimeMs, ctimeMs]`. Device and
file ids are exact decimal strings read from bigint stats, because NTFS ids can
exceed 2^53. Live before/after checks compare the same exact values.

Records saved earlier hold numeric ids and stay readable without rewriting. A
saved safe integer is exact and compares as its decimal string. A larger number
may be rounded, so it never equals an observed file: an unfinished
native-delivery-evidence repair that depends on one is refused with its records
and custody retained. Release retarget continuation compares saved pointers by
SHA-256, so its frozen plans continue unchanged.

### Stale native qualification reset

The packaged `reconcile-artifacts --kind native-delivery-evidence` command has
one fixed repair: remove stale derived qualification joins from an existing
uninstalled operation. It accepts only an `awaiting_assurance` operation whose
pending pointer, journal, version and current package version agree, with no
`install_started`. Its current six-field source seal must identify that same
operation and version, bind the original release and archive, and name Source
bytes that differ from current Source. A current seal, missing seal, malformed
record, busy admission or operation lock, active installation or unknown
effect blocks the repair.

The command preserves the original operation, release, pending and successful
pointers, archive, native manifest and installer, test inputs and logs, CI
requests and observed results, retarget custody, review and reverse evidence,
scope, CLEAR and operational state. Its complete dependency closure records
physical file identity, bytes, directory membership and absences from the
existing readers. Large binary inputs use bounded binary observations; missing
results or observations remain GAPs.

When the dependency closure reads a `VidaStandaloneBuild/v1` manifest, each
`inputs` entry must contain exactly `path`, `bytes` and `sha256`. The byte count
is a safe nonnegative integer and the digest is a lowercase SHA-256 value. The
path resolves relative to the agent package through the existing strict
reference boundary. Other `inputs` arrays remain string references, and
`pack_metadata` retains its existing path context.

`inspect` reads current state. `plan` freezes attribution, release identity,
Source and dependency observations, and beforeimages or absences for the fixed
`tests.json`, `source-seal.json` and `assurance.json` files. It reserves an
operation-owned repair namespace and stores complete custody before removal.
An incomplete or foreign namespace is UNKNOWN and is not reconstructed.
`apply` and `resume` use the release admission and operation locks, recheck the
frozen inputs under those locks, and durably record progress before each
atomic file removal. A retry accepts only the exact beforeimage or expected
absent postimage with intact custody and unchanged dependencies. Unexpected
bytes or missing custody preserve UNKNOWN. The three removals are recoverable
steps, not one filesystem transaction.

Reloading frozen Source observations preserves their serialized identity.
Parsing an unchanged observation must not make the same bundle appear to drift.

The synchronous local test-evidence, source-seal and assurance writers acquire
the same admission lock followed by the operation lock. They recheck pending
operation and repair state under both locks. A writer is denied while a repair
is active or UNKNOWN; after completion it may write only genuine current proof.

Success requires all three derived joins to be absent, every original byte and
absence to remain in custody, the protected closure and pending operation to
remain unchanged, and the repair state to be complete. The result reports
`awaiting_new_qualification` and explicit missing-evidence GAPs. This repairs
consistency only. It does not qualify a payload, grant Source rights, install a
native package, accept a Runtime, create missing results or observations, or
change existing release artifact formats. Initial qualification uses synthetic
fixtures; original-target execution remains inspect-only until separately
admitted.

The optional GitHub adapter reads exact run attempt, immutable workflow definition,
required job/steps and artifact metadata under explicit controller policy.
Provider ZIP integrity is separate from nested archive/asset integrity. Reuse
guarded archive APIs; missing optional ZIP support remains a qualification GAP
without dependency installation or a custom parser. No provider profile/pipeline/
credentials is activated and no real CI output exists. Source ingress/publication
authority remains a separate decision under the Sidecar Git policy.

After transport digest validation and before either archive-entry read, the
observer runs the existing library ZIP preflight once on the bounded physical
transport. Duplicate physical names or entries collapsed by ZIP parsing reject
before selecting result/candidate bytes, including with an available native
reader. Require both preflight and entry-read functions under the existing exact
Source dependency guard. Preserve transport bytes on refusal and recheck them
after successful entry reads. No backend is forced and no dependency is installed.

A project owner's explicit scoped standing Git instruction may authorize the
orchestrating session's commit/push between successful pack and final assurance;
this does not make the package CLI a Git caller or grant Runtime acceptance.
For this Source repository, `AGENT.sidecar.md#source-package-git-policy` owns the
required ordinary commit/push order. Failed formation does not trigger it. A
changed included source input or archive invalidates its affected qualification.
`releaseSourceBinding` binds declared current file bytes, excluding `.git`, HEAD,
commit metadata and `dist`; ordinary commits with unchanged included bytes do
not change that binding. Consumer Git authority is separate.

One admitted maintainer process owns candidate allocation and worker launch.
Packing and installation return control asynchronously and expose actual
operation/PID status and stage duration. Native installation uses the exact
qualified target asset. Its delivery manifest declares the destination, PATH
change, ordering, prior-install preservation and supported rollback effects; npm
global installation is not proof of native primary installation. Verify version,
all public command routes, physical instruction discovery, native/WASM behavior
and offline runtime independence from an unrelated cwd. SDK library dependency
qualification remains separate from public agent installation. Interrupted or
failed verification inspects the exact installed
artifact before repeating effects. Registry publication, consumer initialization,
configuration overwrite, commits, tags and push are outside this command.

The native default user-bin is `%LOCALAPPDATA%/Programs/vida-agent/bin` on
Windows. On Unix it is `XDG_DATA_HOME/vida-agent/bin` when `XDG_DATA_HOME` is set,
otherwise `~/.local/share/vida-agent/bin`. Version- and operation-bound release
trees are siblings of `bin`. Preserve existing npm shims and explicitly declare
PATH changes in the delivery manifest. First publication uses exclusive creation;
an upgrade binds CAS to the exact observed prior entry. An unknown installation
outcome requires observation and reconciliation before another effect, not blind
replay. The manifest declares prior-install preservation and supported rollback;
consumer configuration and DB/WAL/SHM remain external.

Compilation uses deterministic pinned tools and explicit build inputs, retaining
useful function/class names and disabling ambient dotenv/bunfig/build-environment
configuration. Minification and bytecode require actual command/native-resource
checks; performance or size improvement is claimed only from comparable measured
evidence. Operations target completion within two seconds. Long operations expose
asynchronous start/status responses within that target and retain total elapsed
time. A slower result triggers causal optimization of duplicate work, reads,
caches and contention under the lifecycle policy; it is not an implicit timeout.
Native CI build/artifact verification and English product-
version release notes/scripts are prepared and qualified without executing
registry or GitHub publication merely as a test.

Standalone acceptance traces SA-CLI to public command/runtime independence,
SA-RESOURCES to immutable resource/native provenance, SA-STATE to external
consumer state and existing governance, SA-OPT to measured pinned compilation,
SA-RELEASE to one operation and exact native assets, with separate SDK library evidence, SA-NOTES to
current English product/version notes, SA-CI to native-runner build/artifact/install checks with separately qualified local agent behavior
and prepared publication tooling, and SA-ASSURANCE to fresh final reviews, reverse
validation, CLEAR and attributable delivery observation. The accepted trace is
retained in `.agent/work/teamlead-standalone-release-20261001/WORK.md`.

Agent behavior tests, coverage and CRAP run locally as development tasks. Build, packaging and
installation checks belong to CI/CD and are not local agent test tasks. Do not
create or run build/install test suites, compiler probes or copied-package
installation harnesses. CI/CD may run delivery checks and only the named tests
in the maintained fixed release-assurance profile above. Full coverage, CRAP and
mutation remain separate development tasks. Mutation requires an explicit manual
launch. Missing local or CI/CD evidence remains a GAP, never a pass.
Runtime qualification and attributable user acceptance remain separate from
CI/CD delivery checks and local Static evidence.

Public agent installation and system updates require the qualified standalone
asset with embedded pinned Bun. An SDK/npm archive is not a fallback delivery.
Keep the current pending candidate identity and preserve any uninstalled archive
and actual receipts. Retargeting uses supported bundle-owned reconciliation; no
manual journal edit, invented successful installation or replay of UNKNOWN
effects is permitted. Native and CI acceptance retain their actual GAPs. Only
verified installed native behavior can establish developer readiness.

Standalone resource materialization drains every started write in its bounded
batch before releasing the owned lock after a failure. A loader failure before
file creation permits identity-checked cleanup of its empty stage. Once a file
open/write is attempted, preserve the partial stage and its bytes for inspection;
do not start another batch or publish an incomplete destination. A known staging
failure can release only its exact owned lock after all writes have settled.
Destination publication uncertainty retains the lock and permits no automatic
reissue. These custody checks do not establish power-loss durability.

## Scoped source and lease continuity

Host and CLI consumers use the same canonical codec for `CoordinationLedger/v1`.
The ledger uses its schema collection limits and an 8MiB encoded byte bound.
Its tickets, claims and history records keep those component bounds during
comparison and validation. They do not inherit the 10,000-node limit of one
untrusted ingress message. Ordinary ingress retains that limit. Existing v1
canonical bytes, digests, CAS, FIFO and authority checks remain unchanged.
Direct ledger validation captures one owned descriptor image before schema and
semantic checks, and success returns that mutable image without caller aliases.
The codec validates its existing captured image without recapturing it. Capture
failure or encoded-byte overflow returns `SCHEMA_INVALID` at `$` without
converting arbitrary thrown values. Canonical JSON that reaches the schema gate
retains its ordered diagnostics. Optional host clock observation follows schema
success; the returned image grants no later authority or freshness.
Composite continuation receipts have a 64MiB aggregate bound and validate
property descriptors before reading fields; accessors and serialization hooks
are rejected without invocation.

Read-only session inspection reads Work, Ledger and Journal in one database
read transaction. Its returned versions describe one committed snapshot.
It does not open a writer, renew a lease or make the snapshot valid for a later
effect; that effect still checks current authority and CAS.

The existing `VidaLocalSessionInspection/v1` view includes a typed derived
diagnosis. Its evidence reuses the returned Work, Ledger and Journal versions;
it contains no raw payloads and performs no additional database reads. Reasons
describe observed predicates: incomplete preparation (Work and lease, no Journal),
pending observation, expired lease, absent Work/Journal, or a persisted snapshot,
in that order. A persisted snapshot is not an admission or readiness verdict.
Only incomplete preparation suggests the existing `recover-unprepared-work`
route for its read-only inspect mode. The advisory grants no apply, release,
retry or execution rights; its `rights_granted` is always false. Every later
operation still reconstructs eligibility and checks authority, ownership and CAS.
Expired or pending evidence suggests no changing route. Malformed, foreign or
conflicting rows fail the existing inspection guards before any diagnosis is
returned; they are never converted into a successful absence or no-effect view.

Project membership for a repository path comes from the deepest matching
configured `project_root`. Equal deepest roots are explicitly shared by those
projects. A nested root owns its descendants and excludes a broader parent
project there. Membership comparisons are case-sensitive on POSIX and
case-insensitive on Windows. The public singular path resolver keeps unique-root
callers unchanged and requires an explicit selected member for an equal-root
path.

The public scope command accepts `--path` for paths that belong to a selected
project and for repository-shared paths outside every configured project root.
An outside-root path becomes source evidence only through the exact current
scope and selected `ProjectContext`; it does not grant write authority. During
admission, every `allowed_paths` and `implementation_paths` entry is checked
against the selected project before the source snapshot or lease capability is
created. Configured wiki, internal and skills locations are informational and
do not form a closed path allowlist or change `code_selectors`.

Repeated `--repository-path` values remain limited to exact repository-shared
files outside every configured project root. They enter the same current-v1
bounded, stable, no-follow snapshot as `--path`, but provide read-only evidence
and never source-write authorization. Duplicates, collisions, traversal,
symlinks and unsafe paths fail.

Admission creates an active coordination ticket bound to the exact work,
repository, projects, thread and source snapshot, with one real same-work
execution claim and its normal lease expiry. Read-only stages retain those
identity and freshness bindings
without reserving future implementation files. Only an actual configured
assignment with `mutation_scope: repository_source` and `source_write: true`
may acquire writer ownership, immediately before issue and before effects.
The boundary rereads the declared source and binds current work, ledger and
journal versions. It allocates an ordinary current-v1 ticket and exact file
claim; the preceding execution-only ticket and claim are released without
changing immutable authority fields. Earlier overlapping writers queue by FIFO. Disjoint
writers in the same project can proceed independently.

Contention and handoff blocking derive from normalized actual exclusive
resources, including file case aliases and explicitly claimed shared resources.
The execution resource is derived internally from the exact work ID; users
do not choose or maintain keys. Repository, tenant, project, BR, SR and AC
navigation keys retain their identity and trace meaning but do not create a mutex. Released or read-only historical
tickets do not enlarge a current handoff component. Explicit shared resources
preserve coherent ownership and FIFO; metadata equality alone cannot force
unrelated work to wait for another work item's delivery or Runtime acceptance.

Accepted terminal source completion must release file ownership before read-only
verification, reviews or user Runtime waiting. Two boundaries remain distinct.
A NEW terminal report validates the observed current project-source snapshot
before binding its `source_scope` and accepting the observation. Cleanup of an
ALREADY durable exact `reported_complete` journal success uses its matching Host
attempt `completed` result and exact current issue/reservation/generation/CAS.
That matched durable terminal success permits release of only its own file claim,
even if its prior lease expired or a permitted external edit later changed bytes.
Expiry and drift are not completion proof; the matched durable success is.

One co-located journal/work/shared-ledger CAS transaction releases that work's
file ticket/claim and safe unissued queued intents, retaining same-work
execution-only coordination, phase, results and assurance history. Work remains
incomplete and release grants no Runtime acceptance. New execution-only lease
coordination grants no Source-write authority. Permitted drift stales byte-bound
proof through existing fresh-read/invalidation boundaries; it must not retain a
stale file lock solely to make prior proof appear current. A correction uses
fresh scope and FIFO file ownership and invalidates only changed-byte evidence.

Live, unobserved, issued/unknown, Host started/uncertain, foreign or mismatched
outcomes remain fenced pending existing explicit terminal/quiescence
reconciliation. Agent done, expiry or prior Code packets cannot establish release
safety. Read-only tests, reviews and Runtime waiting retain no file-write rights.

Use common ownership reconciliation at report, intake, recovery, suspension and
successor boundaries; exact retry/restart is idempotent. Source now implements
`HostStateStore.commitCompletedSourceReport` to commit journal, work and shared
ledger together, and `reconcileCompletedSourceOwnership` to reuse the exact
durable predicate for historical expiry/drift cleanup without journal rewrite.
Qualification covers expiry/drift, transaction fault, foreign/started negatives,
peer FIFO, correction, retry and sequential writers; current outcomes belong to
the release operation's actual evidence. No nested ordinary CAS, new caller keys or
artifact-schema fields are introduced; Source implementation does not establish
qualified delivery or Runtime acceptance.

Request-pointer equality groups native children under their stable orchestrating
Root identity, preserving the exact repository/project set and same-request
parallel contours. It cannot absorb a foreign session or project. Logical file
resource equality and cooperative ownership do not provide physical filesystem
isolation. Source work here does not mutate a consumer repository; its owner
handles consumer deployment and testing.

An attributable same-owner continuation may cooperatively suspend one issued
unknown read-only action through the existing public route. The exact pending
assignment must be bound to unchanged configured read-only rights, no source
write or egress, with no reservation, pending normalization or host assignment
effect. The operation checks exact work, ledger and journal CAS, thread,
ticket, claim, generation and FIFO, and releases only that owner's ownership,
including an expired claim. Later queued contenders remain unchanged.
Completed predecessors retain their actual terminal observations; their
configured official-docs access does not block release of the pending action.
Source drift alone does not block relinquishing rights: release grants no new rights,
acceptance or continuation. Preserve the original journal, issue, handle,
observations and unknown outcome. Replacement, admission and writer acquisition
still require fresh source bindings. Unknown writer effects remain blocked;
late original replies cannot satisfy a replacement generation.

### Optional task source in one Host

The canonical Host root owns configuration, project context, work artifacts,
SQLite and the shared coordination ledger. An absent task-source binding keeps
the existing same-root behavior. A typed request explicitly opts into another
source checkout. It does not initialize a second Host or grant Source rights.

`TaskSourceBinding/v1` binds the original work, attempt, thread, repository,
sorted projects, configuration, project context, scope and acceptance to both
roots. It retains the observed Git common directory, branch, HEAD and CWD.
Trusted integration checks physical paths and aliases. Matching Git metadata
alone does not establish Host authority.

The existing Host reserves branch, worktree and logical file resources through
FIFO and CAS before issuing a create or adopt action. The session executes the
fixed Git arguments and reports the actual result. An uncertain result retains
the same operation for inspection without automatic reissue. Missing Host state
denies before creating a directory, branch, worktree or task-local database.
When reservation extends the Work's allowed branch/worktree resources, its
compact transition receipt is committed in that same workspace DB transaction
with the exact Work/Ledger CAS. It binds the validated request, prepared operation
and authority, exact added resources and before/after versions. Queued reservation
creates no action; promotion and retry retain the original transition receipt.
History reads verify the exact preparation join and binding rewind under bounded
snapshot reads. Missing or corrupt ancestry stays fenced; current tickets cannot
reconstruct an absent beforeimage. Reads create no schema.

An empty assignment history retains the compact
`TaskSourceResourceTransitionReceipt/v1`. When a resource extension follows
terminal assignments, the producer emits strict
`TaskSourceResourceTransitionReceipt/v2` with its complete native `prior_work`.
The witness must match the prior Work version, identity and binding digest;
every witnessed attempt must be completed or no-effect. Commit reconstructs
the receipt from the actual transaction preimage. Later reads require the
same byte-identical attempt prefix and execution identity before assigning
its prior binding; newer attempts keep their current binding. Earlier history
records retain their own older bindings. Active and uncertain attempts cannot
obtain historical authority from this witness. Assignment IDs and results are
never rewritten to accommodate the new resources.
New readers preserve existing v1 bytes. Strict older v1 readers reject v2;
rollback must not assume forward readability of new history. This changes no
SQL schema, applies no operational migration and grants no execution rights.

Initial-source lineage uses the existing mixed-history proof to bind a read
checkpoint to the current Work version and exact original receipt boundary.
Its atomic Host view preserves the original authorization and bare-receipt
checks. The checkpoint is trusted composition output, not public ingress,
writer authority, command execution evidence or Runtime acceptance.
Before transferring claims or issuing another mutation, the final Host
transaction checks retained action/preparation pairs. An issued or unknown
mutation for the same Work blocks a distinct mutation, including a later
attempt. Exact retries return no command. Inspection and outcome reporting
remain available; another Work uses the existing resource FIFO.
A reported binding also blocks a distinct binding mutation for the same attempt.
There is one observed Source root per attempt. Current read, inspection and
report paths verify the action's exact preparation revision and digest as well
as its operation identity. A mismatched pair grants no root or effect.
Git's [worktree contract](https://git-scm.com/docs/git-worktree) supplies checkout
mechanics; VIDA retains scope, ownership and outcome authority.

Root resolution denies incomplete effect storage, orphan actions and reserved
non-queued tickets without retained effect records. A missing first journal
does not select another root: fresh admission uses the canonical root only when
inspection proves no TaskSource action exists for this Work.

The finite historical settled-writer release reads the exact original attempt's
reported root without requiring a current execution lease or current config.
It verifies protected action/preparation/report pairs, original owner or release,
workspace and scope. Uncertain or ambiguous bindings deny. The historical reader
validates both retained reports and their own digests when an observed recovery
follows UNKNOWN, including the unknown-to-observed status relation. The observed
report does not replace or excuse corruption in the original report. The existing caller
still compares current scoped bytes with the retained postimage before release
and exact retry. This read grants no current execution or Source rights.

Public inspection returns a separate `SourceExecutionContext/v1` projection.
It supplies the canonical Host root, validated Source root, tool working
directory and current binding reference. The controller uses that working
directory for Source tools. Scoped source reads and fingerprints use the same
binding; configuration, intake, artifacts and SQLite remain in the Host root.
The binding retains its original authorization scope. An accepted writer report
may advance the journal's current scoped Source bytes without replacing that
root binding. The ordinary Source reader compares the bound tree to the
durable Journal snapshot. A successful report for the exact pending writer
uses the live file lease and issued action, issue and Host attempt to read
the postimage from the bound tree. The Host compares the declared changes to
the actual owned paths, then rechecks the binding and postimage in the same
transaction that records the report and releases file ownership. Later reads
compare the same bound tree to the newly recorded snapshot.
The projection grants no rights and changes no existing persisted v1 contract.

### Required checks before a Source effect

The Host validates applicable current plan and independent security evidence
before reserving a Source attempt. It uses the genuine Host-created request,
current work and journal, scope and acceptance bytes, task packet and configured
project identity. Actual Cedar and VIDA policy decisions remain required alongside
the attributable scoped human permission. A locally formatted approval receipt
does not substitute for a policy decision.

Admission registers the exact validated implementation scope and acceptance
contracts as current lifecycle references in the same Host Work. Metadata-only
preparation grants no native execution; issuing a wave requires actual admission.
Prewriter stages receive the task packet before implementation exists. Stages
consume implementation results only when their configured contracts require it.

The existing `review_source_prewrite` wave contains a read-only source planner
for all Source work and a security reviewer for high-risk work. The planner
reports actual scope-to-acceptance trace, verification and rollback. The Host
attaches its accepted `source_plan` in TRACE, then advances to PLAN. Security
policy attaches in PLAN. A security report that arrives first remains in the
journal until the plan is attached; an exact retry finishes attachment without
running either reviewer again. Both use `LifecyclePreparationObservation/v1`.
Post-write validation is identified by the configured `ValidationReceipt/v1`
output contract. Delivery and final assurance consume only those validator
results. A prewriter plan is not a validator verdict or validation receipt and
cannot satisfy the required post-write stage. Both gates remain required.

Configuration loading and pure graph inspection remain available for valid
historical configurations. Missing current plan or required prewriter evidence
still denies a Source effect. A post-write security validator cannot satisfy
the configured prewriter gate.

Apply the same high-risk rule in workflow compilation and both Source gates:
high lifecycle risk, or a packet flag of `high`, `security`, `data_loss` or
`migration`. A low lifecycle label cannot cancel a high-risk packet flag.
Preserve the raw packet flags. Use the effective lifecycle risk consistently
when compiling requests, reconstructing engine state and exporting its witness.

Missing, stale or foreign required evidence denies before attempt and effect
markers and before a Source action is issued. High-risk work requires its
configured independent prewriter review and actual observed journal result.
Final assurance remains after development; it cannot supply a missing prewriter
review. Exact completed retries retain their existing idempotency. Changed
source or context invalidates the affected evidence. Cedar's
[authorization contract](https://docs.cedarpolicy.com/auth/authorization.html)
defines policy evaluation; the Host binds its result to the protected operation.

The VIDA guard evaluates the actual configured tool call before its effect. Record read
evidence only after a successful read; a dry-run decision is not execution proof.
The configured prewriter result must be persisted and attached before writer
issuance. The result cannot be supplied later by final assurance. Mastra supplies
the [stage suspension and continuation](https://mastra.ai/docs/workflows/suspend-and-resume);
VIDA retains the approval and evidence contract at the effect boundary.

### Recovery across delivered configuration

Global configuration repair validates disposed historical outcomes under the
configuration digest retained by each protected Work. Current YAML does not
replace original read-only rights. If the digest differs, the reader resolves
current-v1 beforeimages from bounded, applied and released configuration
operations in the configured work root. It verifies operation integrity,
workspace/repository identity and configuration bytes against the stored
digest. Missing or changed original bytes deny; no arbitrary YAML fallback or
execution grant is created.

Terminal synthesis custody retains its capture-time ledger and maintenance
versions. Later unrelated ledger changes and configuration repairs do not erase
custody. The current revision/generation must not precede the capture; equal
ledger revisions require the exact digest. Original Work, Journal, body,
release, ticket and claim bindings remain exact. Active or UNKNOWN effects and
current ownership still block global repair. Recognition never accepts the
synthesis or reissues UNKNOWN work.

Owner: Agent/Core. Business intent: delivering Source or changing the requested
executor must preserve accepted local work and leave a supported recovery path.
The desired repository configuration, the configuration accepted by the local
initialization receipt, and each work's original execution configuration are
distinct identities. A delivery may change desired bytes; it cannot copy another
host's receipt, database, lease or acceptance into local authority. Issued requests,
attempts, models and terminal FAIL/UNKNOWN observations retain their original
bindings. New execution requires an explicitly accepted current configuration.

Recovery control is dispatched before the ordinary current-execution gate.
The Source-only public `run --release-historical-owner true --mode inspect|apply
--project-root ABS --native-session-handle OWNER --baseline-config REL
--request REL` validates a bounded original YAML against the local receipt,
unchanged repository/projects/integrations/schema and an executor-only desired
model/reasoning change. It opens existing Host and original Mastra state for
inspection; it never initializes or resumes a workflow. The inspected request
returns opaque Work, Ledger, Journal, maintenance and original evidence bindings.
Apply revalidates them and releases only the original owner's exact claim and
owned queued intents, with no queue promotion, generation advance or acceptance.
The CLI checks cooperative caller consistency. An owner string or JSON report
is not authenticated caller authority; the trusted invoking session must retain
actual owner/authorization evidence. Missing live caller authority blocks apply.

Three finite predicates are separate: accepted completed readonly activity; one
unknown no-egress readonly issue with no Host writer history; and one accepted
`synthesize_task` preparation, one authoritative completed `develop_task` writer,
and exactly two failed `validate_focused` correctness/requirements validators.
No additional issued action, corrective mapping, reservation, activation or
normalization is admitted by the settled-writer predicate. Its bounded explicit
`preimage_ref` is a pure complete `ScopedSourceSnapshot/v1`, not a response envelope.
The original Work/lifecycle/engine input/requests bind that admitted preimage;
the authoritative writer/journal bind the postimage. Full ordered preimage to
postimage changes must equal all four admitted writer paths and reported changes;
current scoped bytes must equal that postimage. Missing or changed evidence
denies without effects. Inspect does not reconstruct or discover historical bytes.
`test.read` is permitted only for terminal configured validation inspection;
it grants no test execution or broader UNKNOWN readonly capability.

Every journal-backed release checks Journal CAS in the same immediate Host
transaction as Work/Ledger/maintenance CAS. Changed completed or failed evidence
cannot release ownership. Maintenance acquisition checks queued and active
ownership and the frozen global Host/journal/governance state on the same Host
connection inside its immediate acquisition transaction before writing a fence.
The trusted rebind operation owner performs this synchronous verification;
caller booleans and JSON cannot bypass it. Validated cooperative readonly UNKNOWN
evidence remains unchanged. Exact held-operation/token retries preserve the fence.
Host and Mastra databases and filesystem receipts form recoverable sequences;
they do not establish cross-store atomicity.

Because SQLite transactions do not nest, acquisition-verifier Host snapshot
reads use the existing immediate transaction and connection. A private
synchronous scope also permits a receipt-checked maintenance inspection to read
through a deferred transaction on that same connection. In both cases, only the
snapshot reader skips the ordinary held-fence availability check; database
support, receipt/project checks, stored-row checksums and identity, Work/Ledger
pair validation and maintenance-generation observation remain active. The
scope is cleared in `finally`, rejects asynchronous callbacks, and does not
relax nested Host mutation checks. See the
[SQLite transaction documentation](https://www.sqlite.org/lang_transaction.html#transactions)
for its transaction and nesting behavior.

Bundle-owned synthesis qualification repair rederives the frozen plan and its
typed Work projection through this same-store, exact-receipt inspection scope
while its own maintenance fence is held. The subsequent immediate commit still
checks the held fence and Work/Journal/shared-Ledger CAS. Frozen plan decoding
preserves validated field order so the saved exact wire image remains verifiable;
an inspection scope grants no mutation authority or UNKNOWN outcome resolution.

The configured Mastra engine has one Host-owned producer exclusion. Before
storage initialization, start or resume, the actual configured journal and its
bound Host acquire the protected governance reservation in an immediate Host
transaction. Acquisition checks physical database/root, current configuration,
exact sorted projects, workflow/selection/original attempt, Work/Ledger/Journal
CAS, maintenance generation and admitted live claim/FIFO ownership. Mechanical
preparation without intake binds the same configured identity and grants no
Source, native dispatch or recovery authority. Invalid start/resume input denies
before reservation; resume requires the exact current journal observations.

The reservation becomes `commit_unknown` before any asynchronous engine effect.
Only the Host's private in-process handle permits its bounded journal sync and
settlement. Ordinary journal writes and Host ownership, correction, suspension,
retirement and maintenance writes deny during reserved/UNKNOWN production.
Initialization and each start/resume settle only after existing-file inspection
proves actual engine/journal agreement and unchanged current CAS/config/owner.
The read-only engine inspector validates a contiguous configured wave prefix,
starting with empty observations. Each completed wave preserves its input and
appends exactly its configured completed action observations; its output is the
next wave's input. Suspended frontier payloads preserve this chain. Terminal
success requires every configured executed wave and the exact last output as
the result. Missing, future, foreign or inconsistent wave state denies before
producer acquisition or settlement. Correction schedules come from the bridge's
configured correction or the Host-bound journal, never from persisted request
metadata. This inspection grants no recovery authority or Runtime acceptance.
Separate database commits are not atomic. Termination, drift or failed settlement
retains UNKNOWN; close, elapsed time, PID or restart cannot clear or replay it.
Generic governance operations cannot create or settle this protected namespace.

On the first open of an absent separate workflow database, the current
producer prepares the full empty schema from pinned LibSQL in memory.
After the in-memory owner settles and closes, the producer checks its
current reservation and conflicting SQLite sidecars. The native repository
provider publishes the bounded binary image with one atomic no-replace create
and verifies its exact bytes before the ordinary admitted open and initialization.
An existing workflow database keeps the ordinary open and migration path.
The shared workspace database belongs to project initialization and upgrade.
A publication conflict or missing acknowledgment retains the reservation and
fences later producers. Matching image bytes do not establish settlement or
authorize retry, adoption or cleanup.

The CLI admits intake and validates current scope before opening the producer.
Journal-only retrieval inspects actual persisted engine state through the readonly
reader. It constructs the protected bridge only when start/resume requires engine
production; inspection never initializes storage, fabricates a journal, settles
UNKNOWN or authenticates recovery. Data-only admitted execution consumers perform
fresh configuration/project/active-lease/canonical-intake/native-thread/current-code
checks synchronously without issuing a kernel capability. Actual capability
consumers construct the kernel and retain current runtime checks at every later
pre-effect and post-await boundary. No persistent freshness inventory cache exists.
Both consumer paths use the kernel owner's shared live-admission predicate:
current configuration and exact work/project binding, matching active ticket and
claim, thread/generation/resource ownership, future ticket and claim expiries, and
the existing nonblank256-character/control-free native-handle bound. The predicate
returns a fresh snapshot, grants no capability and is not a new public SDK surface.

Canonical JSON retains its existing serializer and finite node/depth/byte bounds,
dense own array elements, descriptor/hook/prototype/cycle rejection and legal
shared references. Canonical emission uses the data descriptors captured during
that validation traversal, rather than reading caller properties again. The
coordination ledger's schema and semantic checks consume that same owned image.
Owned record images have null prototypes. Owned array images temporarily mask
inherited serialization hooks while the serializer runs; those internal markers
are removed before an image is returned for validation. Assertion-only ingress
uses the same traversal and discards its temporary image.
Public authorization, governed-intent and governed-request validators apply
schema and semantic checks to the captured image and return that deeply frozen
owned value. Returning validation success does not preserve caller object
identity. Builders consume the validated intent, and the governance guard binds
its operation hash and request digest to the validated request. Caller getters,
Proxy reads and later alias changes cannot substitute different fields between
those checks. Private ingress capabilities and trusted authorization, approval
and reservation checks remain required.
Runtime envelope validation likewise applies its schema to the captured image;
consumption checks both revisions on that same returned image. Envelope records,
including nested payload records, have null prototypes and independent identity.
The envelope image remains mutable; it does not alias caller-owned records.
Canonicalizer failures preserve the envelope rejection prefix for every thrown
value, including null and undefined. Error instances use their message without
string conversion; other thrown values use String without reading a message getter.
Runtime configuration digests may be reused only for actual
loader-owned deeply frozen configurations. Every digest read still checks live
inherited serialization hooks without invoking accessors; current YAML bytes
select their current configuration. Arbitrary caller objects remain uncached and
fully validated. Digest reuse grants neither authority nor runtime freshness.

Direct bridge callers require the actual configured ledger. Staged witnesses
inspect existing completed persistence under Host exclusion and never initialize
or resume engine storage. Missing journal is not engine-absence proof. Crashed
UNKNOWN reconciliation still requires the exact authenticated recovery-control
ingress and shipped artifact repair; local handles and test capabilities do not
provide that authority or user Runtime acceptance.
Physical identity checks detect persistent file substitution. SQLite connections
open configured filenames; these checks and Host exclusion assume cooperative
managed writers. They do not provide a descriptor-bound no-follow guarantee or
isolation from hostile same-user filesystem replacement.

The recurrence prevention contract also requires the complete original scoped
snapshot to be retained at admission before any writer effect, within the
filesystem provider's supported durability guarantees, through
the work's existing artifact references. A digest alone cannot recover missing
preimage entries. Fresh local admission publishes canonical `ScopedSourceSnapshot/v1`
metadata through contained exclusive creation under the configured work root,
at `<work-id>/scoped-source-attempt-<attempt>.v1.json`, and references it through
the existing Work artifact array. It retains every ordered scoped entry,
including absent files; it is not a source-byte backup or rollback payload.
The same-attempt preparation may reuse only exact existing bytes. Partial,
conflicting, linked or oversized evidence denies admission without overwrite.
Host's immediate admission transaction rechecks retained bytes and current
source before commit. Shared Host retries and local returns require the same
immutable base execution run; a competing attempt cannot reuse another attempt's
Work. Existing references must match the original attempt, scope, AC and bytes;
missing or changed evidence denies retry and is never rebuilt from a postimage.
Historical Work lacking the reference is left unchanged. Filesystem publication
and SQL commit remain separate: interrupted preparation can leave an unreferenced
file, which supplies no rights or execution authority. Windows publication
flushes file contents but does not promise directory-entry survival after power
loss where directory synchronization is unsupported. Missing retained evidence
fails closed without reconstruction. Metadata retention does
not close historical proof, artifact repair, engine or installed Runtime GAPs.
Unprepared work without a journal has one finite release-only route:
`run --recover-unprepared-work true --mode inspect|apply --project-root ABS
--native-session-handle OWNER --request RELATIVE_JSON`. Inspection returns the
retained apply request; apply consumes those exact returned versions and original
Work/ticket/claims. The trusted isolated controller must hold attributable,
target-specific disposition authority. A handle, JSON or inspection grants no
authority. Source repair permission does not authorize live disposition.
The existing cooperative boundary applies: the isolated local session/controller
establishes actual human authority in its current conversation before invoking
apply. The CLI checks the declared owner, original context, disposition pointer
and current CAS; it does not authenticate the human directive or create another
issuer, token, Desktop or machine-trust dependency.

The first release records a calendar-valid RFC3339 timestamp in the operation's
created_at field and uses exactly that same string for each released claim's
renewed_at. An exact lost-ACK retry validates the retained operation value as a
string and calendar-valid RFC3339 timestamp before constructing typed claims; it
preserves that exact string and returns durable state without another release.
Missing, non-string or invalid retained time is denied with
`unprepared recovery operation timestamp invalid`, without a fresh-time fallback
or state change. The current CoordinationOperation/v1 schema checks timestamp
shape but admits impossible calendar dates; Host applies its existing RFC3339
validator at this boundary. No schema relaxation, coercion or new artifact format
is introduced.

This route accepts only the exact same-owner unsealed INTAKE execution-only
claim, with no assignments, journal across any retained attempt or corrective
generation. It validates original intake/configuration/run identity and current
storage mapping. The existing Host immediate producer fence rejects every
pending or UNKNOWN producer, checks maintenance availability/generation and
FIFO, then holds exclusion across the existing-file engine census and Work/Ledger
CAS. The census requires the current engine file, schema, integrity and physical
identity, rejects any corrective-history row, and rejects any surviving
same-work base/corrective/unknown-alias snapshot. Missing, malformed, oversized,
corrupt or incomplete evidence denies; journal absence and PID absence are not
engine or no-effect proof. Corrected work remains outside this finite predicate.
The census preflights row count and aggregate physical bytes in SQLite, then
strictly validates canonical JSON text or JSONB with `json_valid(snapshot,9)`
and bounds decoded JSON bytes before fetching payloads. NULL, malformed BLOB
and JSON5 values deny; guarded projection never decodes an invalid row. Valid
storage is read through `json(snapshot)`, as in the existing snapshot reader
and pinned Mastra/LibSQL adapter. No engine rewrite or parser is introduced.
SQLite's [JSON functions contract](https://www.sqlite.org/json1.html) owns this
storage decoding; VIDA retains the original identity and absence checks.
Its 256-row/8MiB physical and decoded ceilings can also deny a healthy engine with
unrelated retained history. Such denial is an availability GAP, not evidence of
target-run absence; a future paged owner census is required at that ceiling.

Recovery resolves the selected repository/projects through the current validated
configuration and registry at both public inspection and Host apply/retry.
The original baseline still binds the Work, intake, run and engine census;
it is never passed as a current registry snapshot. A valid current configuration
revision change alone does not deny this finite recovery. Changed repository or
selected project IDs, integration mapping or original storage deny. Descriptor
and path metadata with the same identity/mapping are validated by the current
registry, not compared to an unsupported historical registry hash. This grants
no configuration adoption or execution rights. The existing historical-context
reader follows the same boundary. Mastra's
[snapshot contract](https://mastra.ai/en/reference/workflows/snapshots) preserves
workflow/run identity; it does not replace VIDA's owner, CAS or no-effect checks.

Apply suspends only the original execution and releases its exact ticket/claim,
co-committing one current `CoordinationOperation/v1` release row. Original binding,
run/attempt, contracts, artifacts, FAIL/UNKNOWN and other owners remain unchanged.
Exact lost-ack retry verifies the retained request and released postcondition;
changed request, stale CAS or later same-work progress denies. Unrelated ledger
progress is preserved. No new lease, Source rights, journal, Mastra run, configuration
adoption, release qualification or Runtime acceptance is granted.

Ordinary `run` with the exact retained `--intake` may complete existing
same-owner unsealed INTAKE preparation before new admission or engine effects.
Host validates the current binding, live ticket and claim, retained intake,
scope, acceptance and Source snapshot under the existing maintenance and producer
fences. It requires positive engine-absence evidence and matching Work/Ledger
versions. Only the initial blocked Journal is written. The result contains no
actions. Exact retry returns the same Journal version after the same checks.
Ordinary preparation without an eligible intake remains subject to
`GAP-VIDA-RUN-PREPARATION-001` and the existing release path.

A separate ordinary run without intake may start the prepared Journal through
the existing protected producer. A live start handle and the persisted first
suspended engine wave are required before Journal CAS promotes it. An exact
intake retry after that transition reads the current wave through ordinary
admission. Host and Mastra commits remain distinct. Pending or UNKNOWN effects
fence replay under the existing producer contract.

Foreign/orphan ownership, uncertain writer/governance effects, surviving engine
outcomes and unsupported corrective shapes remain blocked. Build/install evidence
belongs to CI/CD; agent-state fault/CAS/retry checks belong to the local test lane.

The initialized-Host `configure` receipt-only mode adopts already authored
profile changes from an exact accepted baseline. It freezes the baseline, target,
receipt, runtime and quiescent global state in the existing strict
`SourceDeliveryConfigRebindOperation/v1` at
`runtime-config-delivery-operation.v1.json`. The standard artifact and its schema
remain unchanged. A reader never converts or resumes an artifact of another kind.
The delivery digest binds its artifact kind and plan. A changed schema tag cannot
reuse a standard operation's digest or maintenance fence.

Apply holds the existing maintenance fence and changes only the receipt through
atomic CAS after checking the frozen target and dependencies again. Resume
continues that exact operation from its observed phase. Pending acceptance and
historical FAIL/UNKNOWN remain retained.

Historical Source correction is retained as a
`RuntimeConfigSourceCorrectionRepair/v1` sidecar and its exact companion records.
The configured continuation owner reads a finite closed transition. It checks
the original fenced operation bytes, each retained Source beforeimage, the
request and report digests, exact changed-path scope and the recorded released
fence. The current YAML, initialization receipt and Source must match the
retained delivery. Runtime admission applies fresh owner CAS independently.

The retained publication operation binds its Source, CI run/result, manifest
and effective installed native executable. A retained same-version report may
prove the transition if the Source, run and artifact differ from the original
installation. Version rollback, foreign fences, changed custody and stale
native evidence deny. The source asset checksum streams through a root-confined
descriptor with the manifest's byte bound and fresh link and identity checks.

The ordinary `reconcile-artifacts` CLI rejects the retired configuration repair
kinds. Preserve historical requests, sidecars and archives, including incomplete
or uncertain outcomes. Closed-transition inspection returns proof while the
original writer effects stay in custody. The current `configure` route creates
profile-only operations and denies recovery through a historical operation.

A historical terminal capture may cross its own maintenance
acquisition only when the verified held receipt binds capture generation plus
one to the held and current generation. Unfenced checks retain exact equality.

Original-task continuation remains separate from receipt adoption. The historical
terminal review exception binds captured pending synthesis to its two distinct
admitted research predecessors. Original completed
observations, activation and normalization bindings, Work artifacts and capture
refs must agree. The bound repository verifies canonical record bytes both
before authorization and after authorization under the producer fence.
Historical receipt reads validate retained facts and the exact completed prefix
without depending on mutable old files. The original research exposure marker
is preserved. Only the exact captured pending item permits that marker during
historical continuation; ordinary engine exposure guards remain unchanged.
Continuation grants no execution or acceptance rights.

Original-task continuation binds
the accepted configuration and installed-runtime transition through fresh
Work, Ledger, Journal and maintenance CAS. It preserves the original owner,
attempt, scope, acceptance and history. Only the exact original released
resources can be reacquired after contention checks. The configured runtime
joins the latest original-owner ticket to its single released claim and release
operation by ticket identity and the full execution/implementation resource set.
The release disposition and Source intent retain separate pointers. For
`configured-frontier-continuation`, `--owner-no-call-ref` identifies the
`user_instruction_ref` in the current Source authorization and must match
the approved execution reference. A release disposition alone cannot
authorize the continuation. Unrelated
later ledger revisions do not invalidate that release; current CAS still binds
the apply. Reacquisition rejects overlapping owners or waiters. An active
continuation rejects any overlapping active owner and earlier FIFO waiter;
later queued work waits without invalidating the current owner.
The configured runtime returns a real unfinished action; known terminal and UNKNOWN actions are not
automatically reissued. Actual original-owner continuation is required evidence
after delivery, not a consequence of Source checks or physical installation.

The runtime-code reconciliation owner supports a finite continuation of the
same suspended work after a proven delivered configuration transition. The
old Work configuration must match the transition's verified baseline; the
target must match the accepted current initialization and executing bundle.
The Host commits the current binding and same-owner resource reacquisition in
one immediate transaction under fresh Work, Ledger, Journal and maintenance CAS.
It preserves the original attempt, contracts, request pointer and history.

For a closed Source correction, the historical continuation uses the same
operation ID for the Source transition and the forward operation. The verified
old Source snapshot must match the original Work runtime digest. The new
snapshot must match both the closed transition and the executing package.
The released fence supplies the Host manifest bindings. This route requires
an absent active selector. Ordinary forward updates still verify the selector.

A captured known terminal synthesis returns a historical-terminal review action
over its exact retained receipt and body. It does not reissue synthesis or invent
an observation. A persisted unissued frontier may return its exact configured
session request. Current uncertain writer or governance effects deny execution;
retained disposed read-only UNKNOWN history remains unchanged. The Mastra
frontier projection and Host transaction are separate boundaries. A returned
review action grants no Source write or Runtime acceptance.

For a retained terminal engine run, the public consumer retrieves the one
current read-only review from its Host continuation receipt before ordinary
engine lookup. It issues and reports that action through the existing journal
CAS. It preserves the old terminal snapshot and calls neither engine start nor
resume. Lost issuance acknowledgement retains the same issue and UNKNOWN;
an exact report retry returns the persisted result. Delivered-work continuation creation after a proven delivered configuration
transition is supported for exactly two shapes, continued under the original
attempt and retained run: (1) a captured known-terminal synthesis, which
returns one new read-only review action over its exact retained receipt and
body and never replays the old issue or synthesis; and (2) a persisted wholly
unissued single retained developer frontier whose current configuration
inserts exactly one read-only prewriter wave ahead of that developer at the
same run and wave step — projection binds the exact retained developer
request as the immutable beforeimage, creation replaces only that successor
prewriter wave with reviewers derived from the protected intake and current
configuration, and the retained developer request is never issued here: it
advances only after the complete current prewriter reports and the retained
run resumes. The completed prefix, run identity, attempt and acceptance are
preserved and the accepted scope path set is unchanged; the Source scope
digest is rebound only through the exact authorized beforeimage bridge. No
replacement workflow or new run is started, creation and consumption require
no hand-edited Work, Ledger, Journal or receipt state, and no issued,
reserved, observed or corrective frontier item is reissued. The exact
captured pending item of shape (1) is exempt only as an issued, unobserved
item; a host reservation or research normalization on it still denies.
Every other creation input in this family — a terminal run without the
exact capture, a mixed, missing, duplicate, unobserved, reserved or
writer-bound frontier item, failed frontier items, a corrective frontier,
a multi-request or non-developer unissued frontier, a wholly unissued
frontier whose current configuration does not insert exactly one prewriter
wave ahead of the developer, or any input in a non-eligible phase or lease
state — is denied at creation without any CAS write. A denial
decidable by the planner surfaces at the planner inspect/plan route
(`vida-agent reconcile-artifacts --kind runtime-code --basis
configured-frontier-continuation|delivered-config-continuation --mode
inspect`); a denial decidable only at apply — including a current
configuration that does not insert exactly one prewriter wave ahead of the
developer and Host phase, lease and owner-release revalidation at apply —
denies at apply without any CAS write, with an error naming its apply-time
cause and disposition; no planner-inspect result is claimed for it and that
inspect route is not presented as its diagnosis (it serves to re-plan the
corrected configuration). A stored receipt whose snapshot
bytes are missing or fail their canonical check is denied at lookup and
referred to the delivered-work-continuation repair route
(`reconcile-artifacts --kind delivered-work-continuation`). This denial is
scoped to delivered-work continuation creation inputs: initial-source
continuation ("Initial unissued Source continuation" section) and
initial-source-frontier code adoption ("Initial-source frontier code
adoption" section), qualified code continuation ("Qualified code
continuation after an installed update" section), failed-prewriter
recovery and transition (the `run --recover-failed-prewriter-owner true`
and `run --transition-failed-prewriter true` operations), owner-release
families (the suspended-engine-frontier owner-release paragraph under
"Partial Source accounting after owner retirement" in the "Terminal
observations and exact owner release" section, and the unissued-empty
preparation release with the `run --release-unissued-owner true` and
`run --release-settled-research-owner true` operations) and ordinary
corrective resume keep their existing owners and are not denied by this
paragraph. UNKNOWN as a
creation input — an unknown-status snapshot or an issued item with no
observation that this creation attempt did not issue, other than the exact
captured pending item of shape (1) as an issued, unobserved item without a
host reservation or research normalization — denies creation and is never
cleared by continuation; an UNKNOWN created by this
continuation's own issued review is retained, remains fenced until a
terminal result, an exact report retry, a
no-effect proof through its owning operation, or reconciliation through that
operation, and is never replayed. The 256-row/8MiB engine-census ceiling is
an availability GAP, not a shape denial under this paragraph and not
evidence of target-run absence. This paragraph
defines the Source-contract supported set; installed delivery and chained
configuration/code proof for this family remain pending under the
installed-evidence rule (missing installed/native/caller and attributable
user-testing evidence remains a Runtime GAP; fixture success never supplies
it) — Source checks do not establish installed continuation.

The artifact reconciliation owner provides `--kind delivered-work-continuation`
with `inspect`, `plan`, `apply` and `resume` for a stale stored receipt digest.
The receipt payload must satisfy its current contract and exactly match the
linked Work, Ledger and Journal. Repair preserves their bytes, the owner lease,
rights, outcomes and acceptance. It changes only the stored digest and its own
repair operation. Plan retains exact beforeimages and dependency CAS.

Repair reservation shares session-producer exclusion. An active or UNKNOWN
producer denies reservation. A reserved or UNKNOWN repair denies new producers
and continuation reads. Application and repair completion commit atomically;
exact resume checks the dependency tuple and afterimage. Changed payload,
state, owner or dependency denies. This is consistency evidence, not package
qualification or Runtime acceptance.

The configured-frontier validator requires immutable engine snapshot
bytes bound to the old unissued developer action and completed prefix. Its old
request retains the original configuration and Source scope. The action binds
the current target configuration and Source scope separately. Changed Source
entries require the exact authorized beforeimage bridge; a target digest alone
cannot authorize them.

For current prewriter continuation, derive the entire reviewer wave from loaded
repository configuration, the accepted original task and its protected lifecycle
risk. The completed prefix and old developer request stay unchanged. The current
reviewer requests replace only the successor journal items at the same run and
wave step. Compare every request in order with that derivation. Omitted security
reviewers, duplicate requests, developer leakage and issued or reserved items
deny. A caller cannot lower the protected lifecycle risk to omit security review.
The authorized Source entries must equal the actual scope diff; extra latent
entries deny. Successor Work has one permitted projection: advance revision,
bind the current configuration/runtime/Source, reacquire the checked original
owner lease, and enter active review. Lifecycle updates only its revision,
Source revision and configuration binding. Preserve the run ID, input, risk,
scope, contracts, artifacts, assurance and retained references exactly.

The bundle-owned repair supports inspect, plan, apply and exact resume for this
receipt branch. The Host resolves current configuration and the original accepted
intake itself. The intake bytes, task, native owner, project set and workflow must
match their protected bindings. Caller JSON cannot select a different risk or
reviewer wave. Reservation and application retain the existing producer fence,
maintenance generation and exact Work, Ledger and Journal CAS.
For the historical delivery proof, the recorded maintenance generation equals
the closed transition fence generation. A normal configured-frontier proof uses
current Host maintenance CAS and independently verifies the config operation's
actual typed released fence. The prior Work run and Source revision match its Journal, whose path
set equals the accepted Work scope. One reacquisition advances Ledger by exactly
one revision.

Immutable Host history remains readable after later Work progress or lease
expiry. Live repair still requires the exact recorded successor tuple and a
current lease. Interrupted application retains UNKNOWN and blocks a new producer
until exact repair resume. Repair changes only the stored receipt digest and its
own operation; it grants no Source or Runtime rights.

The configured-frontier Host producer verifies the exact existing suspended
engine through a read-only retained reader. It derives current reviewer requests
from the protected intake and current configuration, then commits one receipt,
same-owner lease and full successor wave under the existing transaction and CAS.
The original developer stays in the immutable beforeimage, and the completed
prefix stays unchanged. Exact retry returns the retained result before another
engine read. The Host lookup exposes the whole reviewer wave and each item's
retained issuance/report state. It rejects missing, duplicate or foreign items.
Every pre-existing Host attempt in that configured-frontier receipt is terminal
and remains exactly equal through later history reconstruction. Completed-report
recovery changes only its exact started attempt; it cannot override that terminal
prefix, whether its receipt precedes or follows the continuation.
While that configured reviewer wave remains current, an accepted planner report
may advance lifecycle from INTAKE through TRACE to PLAN. Live lookup preserves
those native phases and the current Journal; it still requires active review,
the original owner lease, exact resources, FIFO, binding and report custody.
Historical terminal-review lookup remains restricted to INTAKE. Planning progress
does not grant Source execution or permit an engine/Journal suffix mismatch.
Both lookup branches require a retained observation's output digest to match
its canonical summary digest, as required by the public report producer.

After a Source change, the verified continuation history preserves the exact
original scope, acceptance and execution-approval references, admission Source
snapshot and session intake. HostState validates these finite admission records
against their original binding. It rederives this temporary validation context
for lifecycle projections and before CAS writes; the context is never stored in
WorkState or accepted from caller JSON. Ordinary validation remains strict.
Changed references, unrelated historical artifacts and old assurance evidence
are rejected. Retained admission history grants no current Source or Runtime
rights. An execution approval for the prior Source cannot satisfy the EXECUTE
gate; current prewriter and authorization checks remain required.

Continuation results compose independently validated, immutable Host snapshots,
receipts and journal components. They preserve their existing fields and reuse
the frozen components instead of validating duplicated aggregate copies against
one ingress budget. Canonical limits still apply to each component and incoming
request. Exact retry returns the retained receipt with no action to reissue.

The Source public run consumer and same-run adapter preserve the old run and
completed prefix, then advance to the current developer only after the complete
current prewriter reports. Their installed delivery and chained configuration/code
proof remain pending. The functional repair checkpoint must already be installed
before the first active receipt is produced. Historical behavior stays unchanged.
Source checks do not establish installed continuation or Source rights.

Runtime endpoint byte evidence retains each endpoint's own declared inventory.
Resolve every selected package-relative file from exactly one valid manifest
input. Validate all input paths, exact fields, byte counts and digests; other
valid manifest inputs do not widen the selected inventory. Compare endpoint
files through a temporary union with explicit absent entries, while preserving
each endpoint's original aggregate digest. Ordinary task scopes still require
equal path sets. This comparison supplies no configuration, Source or Runtime
authority, and does not establish a historical update chain.
Generated SDK exports use the exact maintained JavaScript inventory. Retain
them in the runtime digest and verify the successor manifest against the
installed package; do not require generated files in Source Git. Every copied
target schema must match its corresponding maintained Source schema in path,
size and digest, even when the copied output did not change. Git verification
still covers all maintained runtime and task-source targets.

The Source normal-config planner selects the actual wholly unissued request;
it requires no invented issue or terminal capture. It preserves the Host-bound
human Source instruction and verifies its exact original scope, owner and task.
The retained suspended frontier may be in implementation or awaiting-followup
execution phase; verify the actual unissued developer through the retained
engine before resuming. The historical terminal-review predicate is unchanged.
The config operation covers the full repository registry while the task retains
its exact project subset. The config operation ID and native update operation ID
remain distinct. Resolve the native update identity through the existing release
owner and compare the installed executable's own byte observation with its
selected manifest. Caller reports alone do not attest an installation call.
Installation in another environment consumes the immutable artifact and its
manifest. It requires no Source checkout or developer-host paths/state. The
target owns its one integrity/post-install observation. Reuse that structured
result only for that target; it does not establish admission or current runtime
in another environment.
The Source repository adapter checks changed files against exact regular local
Git blobs, including their size and bytes. Reported hashes are only hints.
Local commit evidence does not prove remote publication or grant rights.
The package-runtime endpoint diff is independent from task-source mutation
authority. The existing self-development permission and native release owner
cover an authorized causal package correction; task implementation paths do not
limit the installed runtime's inventory. This evidence never extends task Source
rights or substitutes for actual whole-package qualification and installation.
Only accepted implementation and documentation paths may change in this scope
bridge. Paths present solely for reading or evidence remain unchanged. The
documentation set is maintenance scope, not Source-write approval; retain its
sidecar policy and final DocFlow. Do not require a delivery CLEAR checkpoint
before the read-only prewriter. Every configured-frontier report, issue, resume
and returned offer first runs the ordinary admitted current-runtime guard.

After this continuation, the admitted runtime guard can use the current package
inventory only through the validated Host-stored normal continuation receipt.
Join its original intake reference, owner and prior binding with the current
runtime/configuration/schema and ProjectContext. Keep the protected original
intake unchanged. Ordinary admission still requires its original inventory.
For historical corrective rebinding, the Host-stored historical corrective
successor receipt is an admitted join of the same kind: its successor binding
equals the current Work binding on every plane, its prior Work carries the
identical protected intake reference, and its target configuration,
runtime-code and schema digests equal the current configuration and executing
bundle, whose live snapshot digest the guard still binds. A work with no such
receipt, or with coexisting initial/configured receipts, receives no join.
The admitted development packet applies the same successor join to its
completed research/synthesis prerequisites: an item of the verified
recovery-1 journal prefix may carry the prior scope/configuration only when
the stored successor receipt joins the exact work, attempt and base run and
its successor binding equals the current binding on every plane. The general
prerequisite check and the task-synthesis recheck share this one predicate;
absent, foreign or ambiguous receipts receive no join and the packet denies.
On a successor-bound Work the same join admits the retained A-bound scoped
Source authorization (`execution_approval`) and A-bound lifecycle
preparation records in writer approval and task-source preflight: the
artifact bytes and reference digests are unchanged, the artifact's prior
configuration, scope revision, workflow and implementation paths must equal
the retained prior Work in the Host successor receipt, a fresh corrective
generation must have been authorized under the current configuration — the
joined generation advances beyond the correction count retained in the
receipt's prior Work and is bound by its own correction-authorization
record in the Work (the journal execution names that exact reference), so a
generation settled under the prior configuration, whose count the successor
transaction preserves, never joins — and the planning-journal observations
those preparations cite are indexed under the joined prior configuration
only under the same fresh-generation guard. Absent, foreign or ambiguous
receipts, or a missing fresh generation, receive no join and the checks deny.
This Source branch requires the qualified whole repair checkpoint before its
first active receipt; installed delivery and actual original-work restoration
remain pending.

Same-attempt correction still requires current scope/configuration and
base-to-corrective engine authority before admission. Before changing an
active strict artifact schema, qualify and ship its supported
artifact/dependency repair command; runtime readers do not fall back to
prior shapes. Historical corrective rebinding is the continuation, within
the original work and attempt admitted under an earlier configuration A,
of a correction whose accepted focused negative findings were recorded in
the completed journal prefix under their original configuration bindings
and whose next corrective generation is authorized after a proven
delivered transition to the current configuration B and, where that
transition changed an artifact schema, after the shipped repair has
restored the attempt's artifacts to the strict current shape.

It is admitted only when the transition is proven by Host verification
against the retained operation record of its existing owning operation —
exact operation identity and released fence and, where the transition
delivered a new bundle, its installation lineage joining the A baseline
to B; caller-supplied material alone does not select or prove the
transition. The proven transition commits a successor Work binding at B —
the configuration digest, runtime-code digest, runtime source revision
and schema digest of the accepted
current initialization and executing bundle, with repository, project,
integration and workflow identity, scope identity, source revision,
acceptance set and correction generation count unchanged — retaining the
A binding of every completed attempt immutably. The same work, attempt
and base run, the same accepted scope path set, and the completed journal
prefix, assignment attempts and negative findings remain immutable under
their original identities and configuration bindings. Before the
successor binding commits, the successor transaction pre-evaluates every
predicate decidable from the retained records and B — failed and writer
stage presence and kind in B, a completed original writer attempt
retained for every develop writer in the failed-stage ancestor closure
under B, retained assignment-index role/profile
stability in B, UNKNOWN or unsettled issued effects, current Source
equal to the journal fingerprint and seal, and
repository/project/integration/workflow, scope, acceptance and source
revision equality — and a failure of any of them denies at the successor
transaction before its commit.

The corrective generation is then authorized under B through the
existing Host correction operation against the successor binding, binding
the base run and the new corrective engine subrun, the preserved next
generation (never reset, never reusing a lease generation as its ordinal,
and including the next generation after one or more fully settled earlier
generations), unchanged scope, source revision and acceptance, the
current configuration B, predecessor attempts and failed actions, and an
attributable instruction reference; no authorization artifact is ever
rewritten, and a generation authorized under A is not executed under B.

Admission still requires the VERIFY phase preserved, a live exact-path
lease reacquired under B through the lease-reacquisition Host transaction
for this family before authorization (correction itself reacquires
nothing), current scope and acceptance equal to the admitted binding, the
current Source equal to the journal fingerprint and seal, every issued
action terminally settled, a completed original writer attempt retained,
and the failed stages present as focused validate/test stages with their
writer in the current workflow closure; receipt adoption and disposal
alone do not authorize execution, and a further FAIL again stops until
another explicit owner authorization.

Every other historical input — an unproven, foreign or ambiguous
transition; changed repository, project, integration or workflow
identity; changed scope, acceptance, source revision or Source
fingerprint; a failed or writer stage absent from B; an expired lease not
reacquired under B; any UNKNOWN or otherwise unsettled issued effect; a
generation authorized under A presented for execution under B; a
corrective generation already issued in part; a failed frontier
whose A-side entry state has no supported release route to a
transitionable state (a settled read-only corrective generation; a
generation-0 validator FAIL without the failed-tester frontier; a
write generation ending in validator FAIL without a terminal
tester outcome); or
artifacts still in a
prior shape — is denied at the successor transaction or at
authorization without any CAS write at the denying step, with an
error naming its cause: a denial decidable before apply names the inspect
route of its owning operation where that operation provides one, and an
apply-only denial names its apply-time cause and disposition, claims no
planner-inspect result, and does not present an inspect route as its
diagnosis. Its history remains retained and fenced.

This paragraph defines the Source-contract supported set. Source checks
do not establish installed correction.

Acceptance evidence: isolated historical predicate controls in
`tests/runtime-config-rebind.test.ts`, concurrent completed/failed journal
controls in `tests/bun/host-state.test.mjs`, and configured terminal-validator
capability controls in `tests/final-assurance.test.mjs`. Required full-chain
qualification additionally covers initialize A, admit work under A, deliver B,
preserve history, diagnose/release only eligible A ownership, repair/adopt B,
commit the successor binding and reacquire the exact-path lease under B,
correct within the original attempt, and restart/interruption at each boundary.
Missing installed/native/caller and attributable user-testing evidence remains
Runtime GAP; fixture success never supplies it.

#### Host-independent recovery-review ingress

All reusable VIDA behavior must remain host-independent. Recovery, authentication,
authorization, execution and assurance must never require a particular machine,
operating system, desktop application or provider. Core defines portable identity,
proof, authorization and session contracts. Replaceable boundary adapters may
implement platform integrations only when separately qualified against those
contracts; platform identity or API availability cannot define Core rights.

In the human-given isolated agent environment, the active internal session and
controller are the trusted caller. Target-specific attributable human intent
binds one read-only recovery review. No external issuer, OS, Desktop, provider
attestation or credential enrollment is a prerequisite for this internal route.
The executing caller and historical owner remain separate roles; the caller
never acquires the historical lease by presenting its identity.

The existing pinned run entrypoint provides a separate `--recovery-review true`
route with exact `--mode prepare|begin|complete|inspect`, `--project-root` and
`--request` arguments. It precedes ordinary admitted execution and reuses
`inspectHistoricalOwnerContext` for original configuration, receipt, engine and
journal evidence despite the supported desired-configuration drift. Mixed
ordinary execution flags deny. JSON input is a bounded export from the trusted
caller's history, not an authentication token or another canonical artifact.
When current configured sources no longer reproduce an original request, the
caller may include its exact `originalContexts` collection. Each entry binds one
expected action, wave, stage, work and attempt to a strict `ConfiguredContext/v1`
body. The inspector validates its selected sources/skills, byte and excerpt
limits, self digest, and complete context/file bindings against the canonical
request retained in the journal and engine. Missing, duplicate, extra, foreign,
or altered bodies deny; a truncated excerpt never proves the full source bytes.
The collection remains in caller history and in-memory validation, and is
excluded from the returned recovery request and persisted Host bindings.

`prepare` freezes caller session/controller, attributable instruction reference,
original repository/projects/work/attempt/historical owner, source scope,
baseline/receipt/engine/current-runtime bindings and current Work/ledger/journal/maintenance CAS.
HostState uses the existing strict `OperationReservation/v1` in the protected
`vida-recovery-reviews` namespace. Generic reservation and settlement deny this
namespace. Its operation key permits one recovery review per original target
and attempt. Local historical checks and CAS run inside the existing immediate
transaction; source reads remain cooperative, not filesystem exclusion.

Historical Source snapshots remain unchanged in Work and Journal. `prepare` reads
current bytes over exactly their declared paths, including prior authorized
in-scope corrections. `begin` and `complete` compare bytes to that prepared
current snapshot. Current bytes never replace historical authority.

`inspect` reads the retained reservation after a Source or runtime update. It
requires the exact saved request, unchanged original configuration, engine,
owner and current Work/Journal/ledger/maintenance bindings. The reservation
must match the entire saved request. Changed current Source or runtime bytes
do not hide a prior `reserved`, `commit_unknown` or `applied` status. This
read-only path grants no effects. `begin` and `complete` still require the
prepared current bytes and reject drift.

The caller retains the full returned request and any required original-context
collection in its same-thread history, then resupplies them unchanged for
`inspect`, `begin`, `complete` and identical retries, including after restart.
`begin` requires that exact request and records `commit_unknown` before the
actual native read-only invocation. The active caller owns invocation and
observation; Core does not dispatch tools. `complete` requires the matching
action/session/controller, native agent/tool reference and full observed
result. A matching terminal PASS or FAIL stores its result digest as `applied`.
Identical completion retry is safe; altered results reject. Timeout, disconnect
or missing observation leaves UNKNOWN and cannot authorize reissue. Lost
original-context custody after begin also leaves UNKNOWN and does not permit
reconstruction or reissue. Result and original-context bodies stay in caller
history; current Source is independently snapshotted at prepare and checked
again at begin/complete.

These checks establish cooperative report consistency, not independent native
tool-origin attestation or Runtime acceptance. Both PASS and FAIL grant no Source
write, owner disposition, configuration adoption or Runtime rights. Original
Work, Journal, tickets and claims are preserved; producer and maintenance fences
remain applicable. Subsequent Source admission requires its own original-context
FIFO/CAS authority. No parallel ledger or cross-system atomicity is implied.

The route is Source implementation; fixture regressions do not qualify actual
native observation, installed delivery or Runtime acceptance. Existing
`CodexDesktopAdapterContract/v1` remains a compatibility surface and does not
supply or constrain internal recovery trust. Active strict-v1 shapes are unchanged;
future changes still require functional bundle-owned artifact/dependency repair.
Supporting facts and qualification limits are in the
[framework reference registry](research/agent-framework-reference-registry.md#host-independent-recovery-review-ingress).

The public session launcher offers `--renew-lease true` for the current live
same-owner work, attempt, ticket, claim and generation. It checks the latest
work/ledger/journal CAS, exact source, scope, configuration, schema and current
bundle before extending the existing sixty-minute lease. It preserves accepted
observations and issued actions. A started or uncertain writer may retain the
same live ticket and generation only while its assignment and reservation
remain bound to that owner, current scoped source and unrevoked source-write
authority. Renewal cannot acquire an expired or foreign fence or resolve an
unknown effect.

Renewal resolves the recorded TaskSource root inside the same Host transaction.
Source comparison uses that root; configuration, scope and intake remain in the
canonical Host root. Allowed writer edits retain their existing scoped check.
An unresolved or malformed Source binding denies renewal without state changes.
Generic CAS cannot release or transfer file ownership while any retained
assignment is started or uncertain. Existing terminal completion or trusted
no-effect reconciliation settles that fence without granting new rights.
An authorized same-ticket no-effect retry advances that ticket's lease fence,
not the ledger admission epoch. A completed Source report traces exact retained
retry-lease edges across that ticket's assignment slots to the current ledger
epoch. Numeric equality of the current lease and epoch cannot admit a chain
rooted in an older epoch. The report releases the file ticket at its current
fence and creates the distinct execution-only ticket, claim and Work lease at
the ledger's current admission epoch. It does not advance the global epoch,
change peer rights or settle started/uncertain effects.
Local-session composition binds workflow attempts, governance capability and
the reconciliation verifier principal to the same admitted HostStateStore.
A completed reconciliation receipt returned by that store must retain its
principal through the adapter before strict receipt validation and result
replay. The standard local-session verifier still authorizes only no-effect
reconciliation; generic explicit verifiers do not change that default policy.
Synchronous proof callbacks must finish before transaction writes. Returned
thenables are rejected and their rejection is observed; a void proof must return
undefined. This rule also applies to exact retries and the final Source recheck.

Expired accepted readonly work may use `--recover-expired-lease true` together
with explicit `--rebind-current-bundle true`. Recovery requires an unsealed
INTAKE work with a completely unissued current wave, no pending unknown native
outcome or writer assignment history, unchanged source/configuration/schema/
scope/acceptance, and verified retained source authorization and research
lineage. Expiry alone never proves quiescence or absence of effects.

An unsealed corrective EXECUTE attempt may recover its expired same-owner
execution-only lease after every issued action in the current verification
wave has a matching PASS. The wave must be a configured validation wave or
the read-only tester wave of a correction that carried forward the writer.
The suspended corrective engine must hold the same requests and completed
observation prefix. Host matches the consumed corrective
authority and every accepted writer result against the current Journal or the
generation-bound recovery archives. The original admitted scope and acceptance
remain bound, and the current Source must match the Journal's post-write
fingerprint. Recovery grants execution only. A subsequent ordinary resume
consumes the accepted verification wave and advances the configured workflow.
Historical planning keeps its original package binding. Packet construction
checks the protected Work and contracts against that archive while admitted
execution checks the current package binding. The lease transaction records a
runtime binding change in the retained Work history so completed assignments
still validate against the package that issued them after restart.

One shared HostState/coordination/journal SQLite transaction checks exact current
versions, active claims and FIFO waiters, terminalizes the expired claim, makes
the old ticket read-only with no rights, and allocates a fresh ticket and claim
at the current delivery generation. It explicitly binds the executing package's
current runtime digest and records the existing attributable authority reference
in CoordinationScopeRebind/v1. It does not advance the global delivery generation,
rewrite prior approvals or observations, replay native calls, or grant delivery.
Recovery validates each completed stage's declared produced contracts. Canonical
research outputs require their bound normalization and artifact provenance;
task-only synthesis is checked as a task-packet prerequisite rather than
requiring an unrelated research result.
The separate Mastra workflow store is preserved; no cross-database atomicity is
claimed. Recovery advances the Journal revision and preserves its digest and
payload. Old ticket capabilities and stale caller versions fail. Overlapping
active owners and earlier queued overlapping writers block recovery.


### Final assurance preparation for an expired terminal attempt

The separate `run --prepare-expired-terminal-assurance true` operation covers an
ordinary PLAN attempt with complete, matching Host and Mastra outcomes and
one expired execution-only owner. Inspect returns the exact request digest.
The trusted local controller records attributable owner consent for
`assurance.prepare` before supplying the authorization for apply. This
uses the same cooperative authorization boundary as other local controller
operations. A file declaration is evidence supplied by that controller.

Apply repeats the evidence checks in one producer-fenced Host transaction.
Consent binds Work, Ledger, Journal, maintenance generation, the expired
ticket and claim, engine and the bound task Source fingerprint, and the exact
preparation files consumed by apply. An open reconciliation gate or an earlier
overlapping queued ticket denies preparation. Only final assurance preparation
may change Host state. The expired lease, ticket and claim remain in place, and the
Journal payload and native observations remain intact. Reviewer dispatch,
Source writes, delivery execution and Runtime acceptance retain their
separate checks. On an unobserved result, inspect current Host and assurance
readback before retry. Stale versions deny reapplication.

### Recovery of an ordinary failed prewriter wave

`run --recover-failed-prewriter-owner true` restores the expired original
execution owner of an ordinary admitted task. Inspect and apply bind the
protected intake, retained human Source permission, exact workspace, project
set, native session, attempt, Work, Ledger, Journal and maintenance versions.
Require active implementation in unsealed INTAKE with no writer attempt.
The original ticket and claim cover only execution of this Work.
Every current item must be an issued read-only `review_source_prewrite`
request with a matching terminal `reported_failed` observation. Missing,
mixed or unknown outcomes, reservations, research effects, overlapping owners
and earlier conflicting queued tickets deny recovery.

Verify the suspended Mastra run, step, complete prefix and current requests
against the Journal. Source, runtime, configuration, project context, scope
and accepted contracts must still match admission. No configuration transition,
installation change or delivered-work continuation is part of this operation.
Under the producer fence, repeat verification and replace only the expired
execution ticket and claim in one Host transaction. Advance the three state
versions and retain the failed Journal payload. Bind the owner recovery to
this failed wave and the exact predecessor and successor ownership records.

`run --transition-failed-prewriter true` requires that owner recovery and its
live successor lease. A live lease alone is insufficient. Inspect binds the
same evidence and current versions. Apply repeats the checks under the Host
fence and archives the failed wave once per attempt before resetting its
issuance and results in the same transaction. Preserve the logical requests
and action IDs from the suspended engine, completed prefix and execution
owner. The next normal dispatch assigns fresh issue IDs. No operation here
issues a writer, changes Source, grants file rights or establishes acceptance.

Status and exact retries return the recorded result without reissuing effects.
Match reports by action and issue together. Only the exact archived body can
acknowledge an old issue, even after a fresh report or workflow advancement.
An old observation cannot satisfy a fresh issue. All required fresh prewriters
must pass before the ordinary writer path can proceed. No legacy recovery
reader or conversion of retained historical records is authorized by this change.

The failed-wave recovery receipt stores complete immutable v1 components. Its
serializer canonicalizes each component within ordinary node and byte limits,
including the component's depth inside the envelope. The recovery receipt and
combined continuation view have a 64MiB aggregate byte bound. Full-body digests
bind the same canonical bytes; component handling does not omit or summarize
history. Generic untrusted JSON bounds are unchanged. Projections expose typed
references and current status without copying these complete bodies into prompts.

The unissued-empty preparation release remains distinct: an exact expired owner
may release only bound unsealed INTAKE preparation with no completed wave,
observation, issue, reservation, host assignment or effect. Preserve that attempt;
admit successor work separately. Unknown issued readonly work is not this case.

`run --release-unissued-owner true` exposes that finite case with
`UnissuedOwnerReleaseRequest/v1` and the explicit `unissued_prepared` predicate.
Inspect and apply use the original owner's handle, baseline engine, scope and
Work/Ledger/Journal/maintenance versions. The existing release transaction keeps
the whole unissued frontier inert. It grants no Source rights, new execution,
configuration adoption or task acceptance. The historical request format and
its completed/unknown predicates remain unchanged.

`run --release-settled-research-owner true` provides a separate finite release
with `SettledResearchOwnerReleaseRequest/v1` and `settled_research`. Each observed
action must be a completed configured readonly assignment with an admitted
research or synthesis artifact. Its normalization plan, activation use, original
ticket, run, scope and observation must match. The retained record, activation
history prefix and changelog event must pass the existing lineage validators.
The reader uses the original research paths and checks their bytes again. It
does not acquire a research write gate or adopt the current configuration.

The successor frontier must be wholly unissued and unreserved. Pending or
unknown effects, failed observations, a Host writer assignment, missing records
or changed lineage deny release. The existing owner, FIFO, maintenance and
Work/Ledger/Journal CAS checks still apply. Release retains all observations,
artifacts, FAIL/GAP findings and the unissued successor. It grants no execution,
configuration adoption or task acceptance. Exact retries return the same
suspension; the prior historical and unissued request formats stay unchanged.

`run --release-readonly-bookkeeping-owner true` uses the distinct
`ReadonlyBookkeepingOwnerReleaseRequest/v1` and `readonly_bookkeeping` predicate.
Like the base route, this family is Source-only (logical bundle `packages/agent`);
consumer roots refuse at the historical-baseline gate. It releases only the
original readonly owner. Every committed activation plan
must bind to the original action, issue, ticket and scope, and its canonical
history prefix must pass strict validation. Normalization plans require a
matching completed observation and the committed physical record/changelog
lineage. Every Work artifact at that path must match schema, stage and bytes.
Absent canonical admission remains GAP; this route never admits an artifact or
satisfies a produced contract. Missing or changed physical records deny release.

There are no Host writer assignments or reservations. At most one issue may
remain pending, with no egress rights and no normalization plan. Preserve that
UNKNOWN and all terminal observations. An inert successor has no issued action
or bookkeeping reservation. Original owner, Work/Ledger/Journal/maintenance CAS
and overlapping FIFO checks remain. Release leaves the engine and all records
unchanged and grants no execution, configuration adoption or acceptance.
An exact expired lease may be disposed while its active ticket and claim still
match owner, generation, resources and expiry. This is not renewal. Any other
overlapping queued, active, ready-for-handoff or blocked ticket denies release.
The prior historical, unissued and settled-research families remain strict.

A config-rebind read may retain a pending activated UNKNOWN from this predicate
only when the original release operation is still exact. The persisted
decision pointer and admitted native session must reproduce exactly one of the
two supported original request intents. The released ticket, its single
released claim, activation ticket and generation, source scope and current
quiescent resource scope must all match. The existing readonly-bookkeeping
inspection revalidates the original activation history. A later global ledger
revision is allowed when that scoped release proof remains exact and no current
ticket overlaps its resources. Rebind preserves the original pending Journal
item and engine snapshot and binds the activation and release evidence into its
state digest. It does not infer an effect outcome, settle or replay the issue,
normalize a result, admit an artifact, or grant Source, Runtime or acceptance
rights.

The historical owner routes may select `--context-history` with an existing
retained `VidaAgentRunResult/v1` body. The caller's configured contexts bind to
one canonical journal action each and pass the existing strict context and
engine checks. The current documentation is not substituted for those retained
bodies. Extra, foreign or changed bodies deny. The export remains cooperative
evidence; it does not authenticate a caller or authorize lease disposal.
This reuses [Mastra's retained workflow snapshots](https://mastra.ai/docs/workflows/snapshots)
for state consistency. Host ownership and the existing SQLite transaction remain
the authority for lease release; the engine snapshot is never rewritten. This
also follows [SQLite's single-writer transaction boundary](https://www.sqlite.org/lang_transaction.html).

Reports of failed native research or synthesis remain durable terminal
observations. They create no successful research artifact and cannot satisfy a
success gate. An exact action, issue and observation retry must return the current
persisted snapshot after a lost acknowledgement, including after wave advance;
a changed payload conflicts. This does not deduplicate external effects.

Known source-writer failure must remain distinct from unknown effects: preserve
the durable original issue and effect identity, create no successful artifact,
and grant no replay or no-effect proof. **Known source-writer failure disposition.** A writer failure is
*known-failed* only when the exact issued action is settled by the
stopped-source capture family in one of its two admitted shapes,
preserving the durable original issue and effect identity, creating no
successful artifact, and granting no replay or no-effect proof: either
(i) an already recorded terminal `reported_failed` observation bound to
its Host attempt settles under the zero-change rule (both writer and
external change sets empty), or (ii) a stopped writer with no recorded
observation has its terminal `reported_failed` observation created by
the capture itself from separately evidenced terminal proof, including
a proven non-empty writer postimage inside the issued paths. The
settlement receipt is the writer failure's negative finding for
correction purposes; correction eligibility requires the drift receipt
(`StoppedSourceCaptureReceipt/v3`, written only for a
`StoppedSourceDriftCandidate/v1` candidate carrying the complete
terminal inventory, actor inventories and per-path external events) —
a byte- or presence-only settlement receipt does not by itself admit
correction. Public exact-ACK ordering continues to preserve the
durable exact retry.

**Recorded partial failure is not settled.** A `reported_failed`
observation already recorded with non-empty `changed_paths` is not
admitted by the drift candidate: the recorded-failure settlement stays
zero-change, and a recorded partial failure — including the shape in
which the Host attempt is already `uncertain` before the Journal CAS
completes — remains denied, fenced to inspect-only disposition. This
delta does not amend that settlement gate; admitting recorded partial
failures would require a separate amendment with its own hazard proof.

**Zero-effect known failure.** When the complete candidate proves the
writer and external change sets are both empty, the settled failure
admits the ordinary correction-generation route in the same Work and
attempt, in this Host sequence: capture settlement; execution-only
lease reacquisition through the writer-correction reacquisition
transaction; then a fresh attributable
`correction_authorization` binding the capture receipt, the exact
observation and its empty `changed_paths`, immutable completed history,
preserved recovery evidence and current scope/acceptance, with the
original issued snapshot as the corrective generation's beforeimage.
The corrective generation re-issues the configured writer at its
original assignment index and repeats its dependent validation and test
closure. Once that writer reports completion with changed bytes,
downstream packet reads compare live current bytes with the accepted
writer postimage, not with this beforeimage (the packet-read rule in the
partial-effect paragraph below applies to both admitted shapes). One
owner-authorized generation permits one bounded corrective
execution. A further writer FAIL of any admitted shape — zero-effect or
partial-effect — stops again and is fenced: a fresh authorization alone
does not re-admit writer correction for a generation-N failure until a
separate generation-N capture/re-arm amendment admits it. There is no
automatic retry loop.

**Partial-effect known failure (active stopped-source route, unrecorded
shape only).** When the
complete drift candidate proves a terminal writer postimage for a
stopped writer whose observation the capture creates — the original
writer's changed paths inside `binding.implementation_paths` and
exactly matching the capture-created observation, a complete terminal
per-path inventory taken at the end of Source I/O, current owned bytes
equal to that terminal snapshot, and every remaining candidate diff
exactly covered by immutable per-path events ordered after Source I/O
ended — those readonly-path events are evidential capture-time proof
(before/terminal equal to the original scope baseline, current equal
to the candidate's verified current entries, `candidate_snapshot.entries`),
never part of the writer
postimage. The proved postimage is the corrective generation's
beforeimage, re-verified against current bytes at authorization time
under two distinct baselines: owned paths must still equal the
terminal snapshot, and readonly paths must still equal the verified
capture-time current entries (any post-capture change on either class
denies; a proven capture-time readonly event unchanged since capture
does not). The
correction authorization binds the postimage digests through the Host
capture-receipt join; the corrective writer's exact file resources are
precisely the proved changed paths (the affected set), never broader
than the original issued implementation paths, and the corrective
writer may overwrite only those paths. Every corrective packet read
for this family compares the authority fingerprint with the beforeimage
reproduced from the capture receipt — owned entries from the terminal
inventory mapped from the terminal presence shape
(`StoppedSourceCandidatePresenceEntry` `{path, presence, sha256, size}`)
into the `ScopedSourceSnapshot/v1` entry shape `{path, exists, bytes,
sha256}` that the fingerprint digest binds to (present →
exists:true/bytes:size/sha256:sha256; absent →
exists:false/bytes:null/sha256:null), readonly entries from the
verified capture-time current entries under the same
presence-to-scoped mapping — and requires live current bytes to
equal that beforeimage
only at the pre-writer issue/entry boundary. After the corrective
writer's `reported_complete` installs its accepted postimage as the
journal source scope, downstream packet reads compare live current
bytes with that accepted postimage under the existing Journal/Host
gates, never again with the pre-correction beforeimage. A packet read
for this family without the exact capture receipt bound to the failed
action denies before issue, with no fallback to the ordinary
fingerprint conjunct. Missing, ambiguous, out-of-scope
or uncertain diff evidence denies correction at the defined boundary
without writes and leaves the failure fenced to inspect-only
disposition. Cooperative terminal-inventory observations are
consistency evidence, not provider attestations; they prove the
postimage the correction is authorized against, and nothing beyond it.
Partial-effect correction is first-generation only: after a partial
correction the journal scope identity and the work binding revision
diverge, so a second partial failure does not re-enter capture or
correction under this delta and remains fenced until a separate
generation-N scope-join amendment.

**Authorization exact retry.** Once authorized, an exact retry
through `retrieveCorrectiveAuthorization` requires an explicit
`implementation_paths` exactly equal to the existing grant
(`authority.allowed_paths` — for F1 the full issued set equals the
grant while the captured `changed_paths` is empty; for F3a the
affected set). An exact match returns the **same**
execution/grant and mints no new execution, authority or
generation; this authorization-retry rule is distinct from the
capture exact-ACK sentence above. Omission of the explicit paths,
or any mismatch with the grant, denies: for an existing authority
the absence **throws** at the retrieve site and never returns
`null`, so the CLI cannot fall through to a fresh
`authorizeCorrectiveExecution` (a second authorization, not a
deny), and no default to the full `scope.allowed_paths` is
permitted for the writer family.

**Lease reacquisition and corrective writer entry.** Capture releases the
ticket, claim and lease and suspends the Work; no correction
authorization is valid on a suspended Work without a live ticket.
Before authorization, the writer-correction reacquisition transaction
re-leases the Work under full CAS and FIFO with execution-only
ownership (`execution:<work_id>`, no file resources). Both capture retry
and reacquisition match the receipt against the released ticket, its
complete ordered claim history and the release operation for the captured
action. Reacquisition also requires the original lease to identify that
ticket and its owner. Authorization
records the corrective transition in the Work's current lifecycle phase:
PLAN→PLAN in PLAN or EXECUTE→EXECUTE in EXECUTE. Of the assurance counters,
the transition increments only the correction count. It consumes the
failure feedback and retires the correction-authorization reference.
Corrections for validator or tester failures follow the VERIFY→EXECUTE gates.
After authorization, the Host establishes the exact file-resource set
for the corrective grant before reserving or issuing the writer. Writer
entry requires fresh `source.write` approval.

**Crash before effect entry.** Only a committed abort counts: while the
approval is still `reserved` and no effect entry was acknowledged, the
Host marks the approval `aborted` and removes the attempt; that
Host-recorded abort — not elapsed time and not a lost entry ACK — is
the no-effect proof. No attempt, observation or reusable receipt
survives the abort, receipt replay is forbidden, and re-issue is an
ordinary fresh preflight, reservation and approval under a new claim;
it consumes no correction generation and grants no broader right than
the original issue. A failed abort after a committed entry marker
leaves the attempt pending and UNKNOWN — either `uncertain`, or
`started` under its `commit_unknown` approval when no cleanup recorded
`uncertain`; both pending statuses are fenced, and neither is abort
proof.

**Unknown-effect writer failure and reconciliation first.** A writer
attempt that started its effect and produced no terminal observation —
by crash, loss or timeout — remains UNKNOWN: preserve its identity,
never replay it, and never infer no-effect from expiry. Two orders
must not be conflated. Capture-first: an issued writer still in the
exact pending shape — Host attempt `started` under a `commit_unknown`
approval, exact issued reservation, empty observation — is settled
directly by exact terminal capture on separately verified terminal
evidence, with no prior generic settlement. Generic-settlement-first:
the Host reconciler settles only the attempt row and writes no
terminal Journal observation, and the public reconcile surface is
limited to unissued actions; after either terminal reconciliation
status (`no_effect` or `completed`) the capture pending-shape guard no
longer admits the issued action, so an issued Journal item that stays
empty remains fenced until a separately named verified
Journal/approval transition is authorized. Neither terminal status
settles the Journal or opens capture or correction for such an issued
item (`completed` resumes only ordinary continuation where existing
gates read attempt status alone), and it never enters the zero-effect
correction route directly. A reconciled `no_effect` predecessor in
the unissued form that the existing claim gates admit is re-claimed
through the same-generation retry-lease fence (retry-lease digest
equality), which is ordinary re-issue in the same generation — not a
correction generation, not capture-settled, and it consumes no
generation. Until a terminal outcome is settled by capture-first
terminal evidence or such a named transition, disposition is
inspect-only and fenced.

**Preflight denial is not a writer failure.** A source-write preflight
denial itself creates no attempt, issue or effect and consumes no
correction generation; after the denied evidence is corrected, the
assignment is issued through the ordinary route. (Zero mutation is
asserted at the pure preflight owner boundary; an earlier full-CLI
stage may already have recorded ownership/queue state, and a previously
authorized correction generation is not unconsumed by a later denial.)
Correction generation remains explicit authority distinct from
ownership lease generation; the configured `max_attempts` keeps its
work-attempt meaning and does not limit correction generation. A2b
writer correction is same-configuration only: a generation authorized
under one configuration is not executed under another, the historical
corrective successor binding does not join the writer family under this
delta, and cross-configuration writer correction is out of scope until
successor admission predicates are separately amended. The denial is
raised before any successor commit, at the defined precommit boundary. The ordinary correction
route keeps the same Work and attempt after accepted validation or tester
failure. The configured assignment index remains its original parallel slot.
An explicit correction generation, distinct from ownership lease generation,
must bind the new Host-issued corrective assignment to immutable completed
history, actual negative findings, attributable `correction_authorization`,
preserved `recovery` evidence, current scope/acceptance and a live exact-path
lease. All issued actions must have attributable terminal outcomes before this
transition; an unknown outcome grants no replay. HostState owns the atomic
authorization and journal transition. A functional bundle-owned artifact
repair command with fenced atomic application and resume/recovery must be
qualified and shipped before changing active current-v1 artifacts. Runtime
readers do not fall back to prior shapes. Correction does not forge a new
predecessor identity, reuse a lease generation as its ordinal, imply physical
isolation or confer delivery/Runtime acceptance. One owner-authorized correction
permits one bounded configured corrective execution. A further FAIL stops
again until another explicit owner authorization; there is no automatic retry
loop. The workflow's `max_attempts` keeps its existing work-attempt meaning and
does not limit correction generation. Repair restore preserves semantic prior
authority in strict current-v1 shape, including explicit generation zero for
base attempts; raw preimages remain provenance. New assignment or work writes
after the frozen repair postimage block restore through dependency CAS.

The corrective plan binds the accepted finding to the affected configured role
and stage. A verification gap that requires further observations may return to
the configured validator or tester and carry forward the valid Source result.
A gap that requires writing tests goes to the configured Source writer with a
grant for the affected test paths. A product defect goes to the Source owner
with scope for the affected implementation and regression tests. Each new
correction revalidates its current scope, runs the required downstream checks
and retains the previous outcomes by their original identities.

A read-only plan selects exactly the failed focused stages and their dependent
validation or test stages. Its active ticket holds only the Work execution
resource. A tester failure can select only the configured tester when no
other stage must be rerun. Only selected stages with effective assignments
create engine waves after risk filtering. The implementation result comes
from the last accepted writer and must match the current Source fingerprint.
For validators outside the selected stages, the current check uses the latest
matching accepted result from the verified recovery archives. Receipt evidence
retains the original action, issue and run identity. The fresh engine records
only the newly issued verification actions. A write correction instead
issues the affected configured writer and repeats its dependent checks.
A write correction may specify `implementation_paths` in
`CorrectiveExecutionPlan/v1`. The list must be a nonempty, duplicate-free
subset of the admitted implementation paths. The consumed approval binds
that exact set. The active writer receives those file resources, and its
packet and Source report are checked against them. A retry with a changed
set is refused. The original Work contracts and the complete recorded
Source fingerprint still govern validation, testing and assurance.
Omitting the list selects all admitted implementation paths for a write
correction. Read-only corrections require execution-only ownership.

Corrective Source preflight may resolve current lifecycle preparation citations
against the immutable original planning journal authenticated by the current
recovery evidence, alongside the current corrective journal. The corrective
packet takes its negative findings from the immediate pre-correction Journal.
Its archived Work and Journal versions, Source fingerprint and failed actions
match the current correction authorization. The first correction uses the same
captured archive for original planning and feedback. Later corrections verify
each required archive once per packet build. The admitted packet builder supplies
the validated original planning state to trusted policy composition;
consumers do not independently reread recovery or project original observations
into the current engine. Each asynchronous freshness check revalidates the live
inputs and binds the planning digest to policy evidence. Observation references
remain unique per run and exact action, issue and canonical summary digest;
failed or foreign-bound duplicates still make a matching tuple ambiguous.
This supplies evidence, never authority to replay an original action.

The explicit correction-generation repair may normalize a proven original
non-corrective Source attempt while its provider outcome remains unknown.
Require the unchanged generation-zero assignment identity, zero correction
count, matching original Host and journal receipts, and the exact issued action
with its retained authorization. Validate a repair-only copied journal with only
the wholly absent `correction_generation`/`correction_authorization` pair supplied
as `0`/`null`, including the nested authorization receipt, before invoking the
strict journal codec. Retain raw journal bytes for CAS; ordinary readers continue
requiring explicit current authority. Partial fields, corrective history, mismatched
authority, competing Source ownership and unrelated unknown effects fail closed.
Unrelated execution-only read-only claims remain unchanged under ledger CAS.
Journals requiring no correction metadata normalization remain unchanged frozen
CAS dependencies, including issued read-only actions without a Host reservation
or observation. Their unknown outcomes are neither settled nor inferred. Every
journal requiring normalization retains the complete issued-action checks;
an unrelated unknown action inside that changed journal still blocks repair.
An observed terminal Host attempt may retain its original started reservation
receipt. Require exact stable attempt fields and a matching recorded observation
and Host result digest; only status, result and result digest may differ between
that original receipt and its completed Host attempt. Preserve both states.
Preserve the
attempt's status, null result and observation, issue, approval, scope and lease;
repair neither releases ownership nor settles `commit_unknown` or authorizes
replay. Freeze work, journal, ledger, governance and maintenance dependencies
and apply all postimages in the existing immediate transaction with CAS. Exact
resume and semantic restore retain strict current-v1 shape. The bundle-owned
repair operation stores an
ordered aggregate of individually validated, bounded rows with a checksum of
the exact stored payload. Its immutable recovery projection is not one public
ingress document; public input and individual row limits remain unchanged.
Owner retirement
and outcome reconciliation remain separate public operations on the actual
owner's state.

Before fresh admission, package-owned executable inventory establishes runtime
identity; caller-selected subsets cannot define that authority. Source CLI and
SDK use the same canonical package-root inventory, including live renewal,
expired recovery and runtime-code-rebind; public run requires the complete
expected exports. Copied-package source or generated-engine omissions fail
before engine construction. Qualification must bind those boundaries to the actual executing package and
current release operation.

Live executable and standalone-resource inventories exclude SafeRepositoryAccess
control sidecars, reclaim guards and their exact UUID quarantine names. These
operational files do not contribute executable identity or delivery inputs;
inventory discovery neither reads their owner records nor removes them. Genuine
hidden sources, lockfile inputs and names that only resemble the reserved
control names remain selected. Historical executable inventory continues to use
the exact selected native manifest rather than rediscovering live package files.

For first clean cutover, old accepted subset-engine intakes are archival or
lawfully superseded only. No old-subset reader fallback or conversion to new
engine artifacts is supported. A developer request that failed before admission
starts fresh canonical work in the same chat. Unknown native effects remain
protected; typed quiescent supersession is neither COMPLETE nor Runtime
acceptance. Recovery accepts only exact owned execution or validated file
resources. Effective graph validation must retain required producers/consumer
cardinality; suspension retires only own unissued queued intents. Their precise
current defect/evidence dispositions remain in the existing audit research.

Append-only coordination history has a finite canonical JSON budget. Prove actual
clean-ledger headroom before first admission. After first clean migration,
closure-safe historical rollover and read lookup are required before sustained
use; this open P1 need does not authorize unsafe current-v1 compaction or an
invented work-count limit. Optional answer/save research surfaces and partial-init
recovery remain requirements with current implementation/qualification gaps.

Paused-work resume reads an archived release only through the Host-owned
`agent_host_ledger_archive_locator` row of kind `paused_release` for the exact
work, attempt, run and paused Work revision. Its canonical
`PausedReleaseArchiveLocator/v1` payload binds `identity`, `attempt`, `run_id`,
`work_version`, `journal_version`, the released `ticket_id`, `claim_id` and
`release_operation_id`, the rollover `operation_id` and the `archive` key. A
present locator that differs in any field, digest or archived record refuses
before effects; no other release is substituted. Without a locator the release
must be proven in the active Ledger. The newest archive, a release revision and
the current head are never used to find one. Read-only repair preflight applies
the same rule. Contender checks, generation, FIFO sequence and Host/Journal CAS
stay on the active state.

`acquireLedgerRolloverFence` binds the recorded token to the rollover purpose,
workspace, revision, generation, complete binding and the quiescent Ledger
revision and digest at acquisition (explicit null when absent). Each phase
before publication authenticates against its own live Ledger read. A held
retry or release uses the operation's archived head if present, otherwise
the live head. These projections only authenticate the token. Replay uses
the verified receipt's archived head. Ordinary tokens issued before this
binding are invalid on disposable stores. General maintenance
credentials and rollover credentials cannot authorize each other's mutations.
The private release check accepts either purpose and verifies it again after
closure authorization. The operator keeps the original held receipt and token
after release. The archive stores the held fence digest in
`LedgerRolloverReceipt/v2`, never the raw token. Only disposable stores use
this format before activation.

Rollover preflight checks temporary object names and the exact main schema
in one query. Pending and receipt lookups share that validation only within
the same transaction before callbacks or schema changes. Acquisition checks
the schema again, including temporary objects on the same connection.

To continue an existing archive chain, supply the preceding held receipt with its token
to both preflight and acquisition. Both verify the archived operation and
generation, held digest, token, unchanged projects and exact released
successor of that fence. A later archive in the workspace disqualifies an
otherwise valid older release. Both checks require the live Ledger to
continue the verified archived segment. Acquisition compares the observed
prior digest and runs the trusted acquisition verifier. Before writing
the fence, reject writes on the same connection or a changed main or temporary schema
version during verification and recheck the rollover schema. A missing fence with archived
history, a pending intent, a reused operation ID, an unrelated release or a
release without a committed rollover cannot start another generation.
When the preceding receipt is omitted, a workspace-scoped lookup distinguishes
an absent rollover record from missing caller evidence. Both cases refuse
acquisition. A matching row alone grants no rights. Maintenance also distinguishes
an excluded project from a repository and physical root that derive a different
workspace identity. Neither diagnostic reveals a path or token.
An authenticated retry of a committed operation returns its receipt even
after later rollovers, subject to the pending guard and original Ledger head.

The [approved automatic rollover policy](decisions/host-integration/ledger-rollover.md)
requires capacity for each in-flight indivisible action to record its outcome
and pause safely. Once admission stops, new handoffs and execution retries
must wait for verified rollover and fence release, including across restarts.
Reading an authenticated receipt without repeating the effect is not a new
attempt. An unknown outcome retains ownership pending reconciliation.
On copies with the rollover schema, a successful Ledger write that exhausts
the record, reference or byte reserve records the workspace in
`agent_host_ledger_drain` in the same transaction. While that row exists,
Host refuses new tickets, promotions, TaskSource inspections and workflow
assignment attempts, including retries. Check action capacity before reserving
approval or writing an attempt. Already started attempts can record outcomes.
An exact issued receipt remains readable. Regaining capacity, reopening
the database or abandoning a fence does not remove the row. Only release
of a committed rollover fence clears it, after receipt and successor checks.
A new Mastra wave checks the shared Ledger even when issuance changes
only the Journal. The issuing transaction includes the candidate wave
when counting outstanding work and checks release records, references,
bytes and revisions before committing. An existing issue can still report.
On installed copies, a reserve refusal for new rights against an existing
Ledger or for inspection, Mastra wave or workflow admission rolls back the candidate and commits
only the drain marker under the same writer lock. A rejected initial
import cannot start a drain. This does not yet cover every
action or reserve all in-flight outcomes.

During a drain, local suspension can release a read-only research wave
only while its durable exposure barrier still says `preparing`. All current
items must be issued, unobserved, bound to the same source and configured
to produce research results. No item may hold a normalization or Host
reservation. Prior waves must have observations and no writer assignment
history is allowed. Every new activation checks admission in the Journal
transaction. A verified prior activation remains readable.

A prepared wave keeps its issue IDs and Journal through suspension and
rollover. An existing activation requires its exact history prefix and
original lease at suspension. On resume a verified ordinary pause locator
and the archived owner release prove the previous ticket. Host checks
the stored Journal version, configuration, scope and activation history,
then commits the new lease and activation plan bindings together. Only
the lease, maintenance generation and derived plan digests change. A
missing history prefix blocks resume. Resume never appends a second use.
Even a fully prepared wave cannot cross the exposure barrier after rollover
until every activation is bound to the current maintenance generation.
The Journal transaction checks the maintenance generation on each new
activation reservation and again before committing possible exposure.
A stale or future plan leaves the issued action available for a valid retry.
After possible exposure the ordinary checkpoint route is closed.

At an authorized maintenance boundary on an installed copy, `settleLedgerDrain`
uses a supplied rollover fence receipt and expected head. Without the drain
marker it only checks for a matching prior publication. With the marker it
commits or recovers that operation, then requests verified release of the
same held fence. Two callers may finish the same release while awaiting
closure verification. A failed release leaves the committed archive and
marker available for retry. The method neither acquires credentials nor
schedules itself. Production triggering remains disabled.

`commitLedgerRollover` is the only publisher. It runs once per explicit call under
the caller's held rollover fence. No threshold, CLI command or Runtime path
calls it. After eligibility checks, the first immediate transaction records
`LedgerRolloverPending/v1` for the workspace. Its canonical payload binds the
held fence digest and proposed receipt, including operation, generation and
both Ledger heads. The row revision is the starting Ledger revision. A refusal
before preparation leaves no new intent.

The second immediate transaction repeats the checks, consumes that exact row
by compare-and-swap and writes the archive, receipt, every new locator and the
empty successor with the next revision and open generation and an unchanged
`next_sequence`. Before commit, the Host checks the stored successor against
the planned version, the receipt against the plan, and each new or retained
locator against its exact preflight value for this transaction. Preparation
and publication independently reselect each retained release from the named
archive and match its ticket, claim, release operation and rollover operation.
Each phase indexes tickets by Work and all claims and operations by ticket.
Within a phase, pause linking uses the Work revisions and digests from the
validated maintenance scan and the Ledger head checked for quiescence.
It reads the catalog of capture, Journal and corrective history tables once
when needed. Publication and retries repeat these reads in their own
transactions. The successor still requires a separate readback.
Each phase and the final readback verify the full archive once per workspace,
revision and digest. Historical
reads derive the expected successor digest from the archived Ledger itself,
so later advances of the active head do not invalidate an archive.
When releasing a rollover fence with a committed receipt, recheck the
active Ledger revision and digest against the receipt's `new_head` in the
final release transaction after authorization. A missing or different
Ledger keeps the fence held. An ordinary rollover can still be abandoned
before preparation. A retained locator for the same workspace and operation
with no corresponding archive blocks fence recovery, publication and release.
If the fence itself is missing, any archive or locator in that workspace
blocks initial fence acquisition. A locator alone never grants authority.
Before publication, during final readback and before abandoning an ordinary
rollover, check continuity with the most recent preceding archive if present.
Exclude the exact newly published segment on readback. The closing Ledger
must follow the preceding segment in revision, FIFO sequence and generation,
accounting for all tickets and frozen contours. An immediate successor must
match the exact empty rollover result. This check can only reject a gap.
Release lookup still requires its exact locator. Loss of even the first
ordinary archive with the successor still active invalidates the held token.
Deleting all publication evidence and restoring the exact starting Ledger
is indistinguishable locally from an unprepared operation.
The first profile archive requires a committed receipt.
A failed publication leaves the intent and none of those effects.
Recovery requires the original recorded token, matching held fence and starting
head. Pending state grants no authority. While pending, the workspace refuses
fence release, consumer migration, maintenance reconciliation changes and
completed-operation replay. A pending row also bars general maintenance
planning and acquisition, including acquisition with a recorded token.
Ordinary Host transactions under the producer fence check for pending intent
before their callback runs. Guarded artifact mutations apply the same check
inside their immediate transaction before entering the action. A refusal
at this point runs neither the action nor its rollback.
This prevents reacquiring a lease through Work
and Ledger CAS even without an open reconciliation gate. Read-only Host
snapshots remain available for inspection when no maintenance fence is held.
Each snapshot uses the generation from its own maintenance check. The CAS
checks the caller's expected generation against that transaction's snapshot.
Even if the fence is missing or released, the Host must refuse reconciliation
gate changes, including implicit closure by a Work write. Only the original
held rollover fence can be reacquired for recovery. Preflight and reacquisition
rebuild the pending plan from that fence and the current Ledger and compare
the complete canonical row without writing it.
After success a repeat by the same fence operation
returns the stored receipt. Every suspended, unsuperseded, incomplete Work
must retain an exact earlier locator or have a matching Journal and a proven
release in the closing Ledger. Ordinary pauses need one final released owner.
At publication its attributed operation must match the Work, thread, request
pointer, intent and Journal digest. Prior owners are allowed only in a
sequence of exact writer admission and source terminal handoffs with ordered
revision intervals. Claimless queue cancellations must name their ticket
and match the terminal handoff or final suspension in the same transition.
Unknown or missing links refuse publication. After Journal replacement the
retained locator pins the original release ID for subsequent rollovers.

Terminal owner disposal uses a dedicated `terminal_owner` locator. Supply
the exact bytes of each original applied `TerminalOwnerReleaseRequest/v1`
when closing its segment. Verify the inspection, Journal, Work revision,
release interval and attributed operation before publishing. Only a validated
corrective execution may link an engine subrun to its base Work. The
`TerminalOwnerArchiveLocator/v1` pins the request digest and release tuple
for subsequent rotations. Exact replay rechecks archived ownership and the
original evidence under the current maintenance generation. A terminal release
cannot authorize ordinary resume or replacement.
For suspended PLAN work with one completed original writer, the Journal may
hold the snapshot after the write. The `writer_postimage` locator binds its
digest to the action and writer ticket. Each rotation checks the canonical
admission artifact, exact reported file changes within implementation scope,
the writer lease and the handoff to an execution-only ticket released by
`session-release` or `settled-writer-release`. Historical expired reports may
retain the same recovery marker in both records for archival comparison only.
An exact ordinary `session-release` replay still requires the normal Host
result check. In one read transaction, verify the current Work, Ledger,
maintenance generation and Journal against the observed pause, then recheck
the archived receipt, writer evidence, ticket, claim and attributed release.
Return the current Host snapshot without a write. A changed pointer, intent
or explicitly stale maintenance generation fails. This locator grants no
resume or replacement rights.

Missing or ambiguous releases and terminal synthesis captures refuse rollover.
Outside the verified pre-exposure checkpoint path, a single pending research
activation on a suspended Work without a lease or
writer history requires a dedicated `readonly_bookkeeping` locator. Its
`ReadonlyBookkeepingArchiveLocator/v1` binds the pause, activation thread
and generation, ticket, claim and exact Journal-derived release. Rebind
checks the original activation and attributed release in that archive and
includes the locator in UNKNOWN custody. Current versions, maintenance and
competing rights still come from the active Host. Archived research with possible exposure
cannot grant resume or replacement rights, even through a relabelled locator.

An
unanswered read-only request on a paused Work does not refuse it: the request has
no write effect, and a refusal would prevent replacement after rollover.

A single stopped writer capture on an uncorrected PLAN or EXECUTE Work uses
`stopped_release` exclusively. Its `StoppedReleaseArchiveLocator/v1` binds
the same pause point and archive as an ordinary locator, with the failed
action ID and capture digest in place of the three release IDs. The receipt
identifies the exact release operation, ticket and ordered claims. The earlier
handoff to this writer can coexist only when its release matches the original
Ledger. Neither release can authorize ordinary resume or read-only repair.
Other stopped captures remain fenced.

The original ticket and claim prefixes, FIFO sequence base and generation
before contour freezes identify the capture segment. From that segment
through the active Ledger, each rollover increments generation once,
each frozen contour increments it once more, and every new ticket consumes
one sequence number. Publication and both readers check that continuity.
Capture retry refuses any later overlapping grant, including a released
grant or a reused claim ID in another segment. Writer reacquisition checks
competitors against the active Ledger and still requires the same config,
current Work and Journal, CAS and an execution-only lease.

A read-only replacement activation or report on the paused Work moves the
locator's `journal_version` in the same transaction as the Journal write. Any
other version change between pause and resume refuses.

Profile rebind reads the original `readonly_bookkeeping` archive across later
rollovers. A conflicting ticket in the active Ledger still blocks rebind even
when its ID matches the archived ticket. Profile apply and replay preserve
the original locator and archives. The released profile fence cannot authorize
another rollover, including one preflighted before the profile change.

#### First archive after profile change

A completed profile change permits a separate first-archive operation only
with a fresh, single-use authorization. Bind it to the operation ID, current
workspace and projects, exact released profile fence revision and generation,
the current Ledger revision and digest, and the ordered terminal requests.
The profile token, a general maintenance grant and an earlier preflight
confer no rollover rights.

Before replacing the released fence, retain verifiable evidence of the
completed profile change. In the acquisition transaction, the trusted
verifier must check the applied profile, its released maintenance receipt,
the resulting files and the exact live bindings. Refuse a changed revision,
an existing archive, a pending rollover, other conflicting work, missing
proof or an ambiguous state. Before and after authorization and during
recovery and publication, require an empty archive and no archive locators
for this workspace, regardless of operation ID. This check applies only
until the first archive commits. Check the connection write count and
both schema versions after each verifier, including writes to another
workspace. A failed acquisition check must stop before profile approval.
`commitFirstProfileRollover` acquires the
fence and prepares the pending record in one transaction. A preparation
failure leaves the profile release and grant intact. A successful
acquisition consumes the grant once.
Only the same operation can recover its held fence or pending publication.
Until publication commits, both rollover entrypoints must find the exact
pending record created with the first-profile fence. A missing or changed
record blocks recovery without writes. Only fresh acquisition can create it.
Check the authorized Ledger head and request identity in both prepare and
publish. Keep the ordinary rollover publication and release checks.

An authenticated exact retry of a committed operation returns its original
receipt without creating an archive, advancing a revision or issuing rights.
The grant owner approves the proposed held fence digest independently.
The `vida-agent/trusted-host` entrypoint under the `agent-runtime-host`
condition exposes `firstProfileRolloverGrantDigest` for this calculation.
Computing the digest grants no rights. The binding records the released fence digest in `bindings_digest`,
the profile operation file hash in `manifest_digest` and the canonical
digest of `{head, terminal_requests}` in `request_digest`. Terminal requests
are represented by their ordered request digests. The trusted
`firstProfileRolloverVerifier` checks the approved digest and profile files
during acquisition. Retain the released fence and the original request
securely for authenticated retries.

A conflicting retry fails. Check for a committed result before attempting
acquisition again. Later operations must follow the archive chain.

Draining active work, automatic triggering, schema installation on a working
store and activation remain open.

#### Workflow completion and delivery

Risk filtering preserves each action's original configured assignment index.
The configured DAG's declared terminal stages identify terminal synthesis
outputs independently of stage declaration order. Only the persisted Mastra
workflow outcome `success` projects completion. A null suspended step with a
failed, canceled or unknown outcome remains blocked; a ledger-only read cannot
infer success from the absence of a suspended step.
Public terminal synthesis and delivery responses join that successful engine run to the
same terminal journal and its exact ordered, nonnull canonical JSON observations.
An outstanding host effect or any mismatch prevents completion projection.
This read projection does not rewrite ledger status or grant delivery authority.
A unique declared terminal delivery requires one completed observation for that exact
stage ID and reconstructs its instruction only through the existing
current Source, implementation, validator, tester and issued proposal checks.

Automatic successor admission groups attributable requests by the existing
validated implementation scope's exact `attribution.thread_id` and opaque
`attribution.pointer`. Equal pointers preserve parallel contours of one request.
All child or disjoint contours of one attributable human request reuse the same
original scope `attribution.thread_id` and `attribution.pointer`. Generated
intake filenames identify operational artifacts, not new human requests. A
genuinely changed human request supplies its own attributable reference; do not
introduce a WorkGroup key or derive request identity from an intake pathname.
A distinct pointer may supersede eligible predecessors only for the exact same
orchestrating session, repository and sorted project set. The successor and
every predecessor's current contracts, journal, work and coordination versions
are validated before one host-owned SQLite transaction admits the successor,
records typed predecessor/successor relations and releases only the eligible
old owner's resources and queued intents. Historical phase, evidence, observations and
pending Runtime acceptance remain intact. A superseded predecessor cannot
resume; active, reserved or unknown source-writing effects remain guarded.
Observed terminal read-only predecessor items are judged by the same
configured completed-read-only capability class used by the completed
read-only release route, including its exact security-prewriter inspection
exception; wholly unobserved issued items keep the strict read-only bar.
Debug corrections carry unfinished predecessor intent and acceptance into the
successor contract. Status and continuation requests do not create a new request
group. Functional bundled current-v1 repair, atomic application and recovery
must be qualified before active artifacts or installed readers are upgraded.
The successor's intake, scope, acceptance and source bindings are checked before
admission. Immediate transaction CAS covers every selected predecessor work,
the successor and the single shared ledger, with current journal and maintenance
bindings. An ambiguous request or an issued/unknown effect does not authorize
ordinary absorption. Exact public intake retry returns the existing admitted
successor; changed intent for that identity conflicts. Supersession is neither
completion nor user acceptance and does not rewrite raw native journals.

The public `vida-agent reconcile-artifacts --kind work-state --mode inspect
--project-root ABSROOT` returns `HostWorkspaceInspection/v1` from the existing
canonical SQLite database. It uses a constructor-free read-only connection:
no database creation, initialization, mutating pragmas or lifecycle advancement.
Missing state fails closed. Its copy/SQLite inspection validates the canonical
composite governance envelope and reads without mutating original SHM/schema/
journal mode. This projection is evidence, not a second status store. The same kind supports `plan`, `apply`, `resume` and `restore`, bound to
`--repair-id ID`; `plan` also records `--actor STRING` as attribution. The
current bounded repair normalizes an absent optional `request_transition` to
null using frozen preimages, postimages and dependency versions in one atomic
transaction. Restoring an applied repair changes only its owned field with
advancing revisions. Cancelling a planned, unapplied repair retains exact Work
bytes and revisions. Its restored receipt records that actual postimage; exact
retry requires the current Work to match it and the frozen transformation.
Contradictory old v1 restored images fail closed; their shape alone cannot prove
whether application occurred. In both cases,
pending, reserved or uncertain native effects remain guarded. This work-state
repair does not establish general consumer configuration/storage migration.

Repair readers decode stored JSON as bounded records. Work and journal
beforeimages have a repair-only representation; they are not current execution
state. Validate a separate normalized copy, and retain the exact raw beforeimage.
Only correction-generation repair can supply missing paired assignment authority.
Request-transition repair cannot change that authority. Check the WorkState
shape before looking up persisted admission history, then validate the
normalized copy through the same history-aware owner as ordinary Host reads.
Accepted lifecycle artifacts may retain their verified prior Source binding;
missing or altered continuation history still denies repair without writes.
Validate the exact frozen transformation before plan retry, applied resume or
restore can return. Check
operation/change/row identity, scalar fields, status-dependent fields and the
existing dependency CAS. At matching planned dependencies, the frozen Work and
journal change sets must equal the complete derived correction set. Applied
resume rejects remaining stale authority. A shortened list cannot prove repair
completion. Malformed data grants no rights and produces no writes.

Consumer rollback binds an authoritative read-only HostState baseline and the
existing maintenance fence through restore. Initialization alone does not close
rollback; the cutoff is the first admitted new-work attempt, including an
attempt whose preparation later fails. `HostStateStore.recordAdmissionAttempt`
persists that canonical cutoff before fresh preparation, with exact request
retry/conflict checks. Current rows, admissions and pending native effects are
compared with the bound baseline; unknown or changed state blocks restore.

The Source primitive `HostStateStore.consumerMigrationState(receipt, mode,
files)` supports `baseline` and `restore` under current maintenance. Baseline
retains historical canonical rows as same-store beforeimages and clears active
rows; restore recovers exact old row semantics while maintenance metadata remains
monotonic. Its synchronous filesystem callback executes inside the transaction.
The internal migration writer and maintenance-release verifier share one persisted
encoding: SHA256 of the exact `JSON.stringify` payload bytes stored in the
operation row. The verifier separately checks parsed semantic binding, status
and fence; it does not substitute canonicalized parsed JSON for that byte check.
This changes no active schema or public digest contract.
SQL and filesystem effects are not one atomic persistence system. The
async package-owned SDK entry `runConsumerMigrationState(input, files)` is
exported through `trusted-host`; input binds `repositoryRoot`, `operationId`,
`actor` and `mode: baseline|restore`. Its callback receives configured
`database_path`, `workflow_database_path` and `backup` bytes only on the initial
baseline, otherwise null. The callback must be synchronous and idempotent.
Unknown/inflight native or Mastra state is denied before callback effects. An
interrupted restore retains its durable restoring state and maintenance fence;
the exact operation resumes. Baseline retry reuses its beforeimages, and restored
retry calls the idempotent callback only when restored rows/admissions remain
exact. The SDK helper and repository-only deployment adapter require actual current
qualification before consumer deployment. No migration CLI is implied; current
installed readiness comes from public release state and delivery evidence.

Retain the canonical database and its WAL/SHM at the configured path, partition
archived work children around that authority, and obtain a consistent database
backup. Do not rename the live database root or substitute physical database-byte
equality, timestamps or maintenance generation for semantic state comparison.
Existing tasks remain inactive provenance, not migrated work. Required full
consumer snapshot restore is allowed only before the first new admitted attempt
and retains maintenance/CAS across the filesystem effect. Source primitives and
focused tests do not prove deployed consumer readiness or Runtime acceptance.

The retained selector cutoff path uses `withHostStateExclusiveTransaction` for
canonical SQLite immediate exclusion through selector/witness recheck and atomic
filesystem witness publication. It creates no persistent wx lock; process
termination releases SQLite exclusion. A historical orphan marker still fails
closed pending explicit maintenance/terminal repair or retirement of the old
selector. PID/age heuristics do not authorize deletion. This establishes no
power-loss guarantee or SQL/filesystem atomicity claim.

Research artifact repair plan/apply resolves Ajv, YAML and schemas through the
existing executing `runtimePackageAccess` package root. The explicit consumer
root anchors repaired artifacts; it is not a validator/dependency source and
needs no copied `vida-agent` tree or alias fallback.

A fresh Host context with no retained assignments may inspect an absent optional
Mastra journal table/row read-only without creating it. Retained started or
uncertain Host assignments require their journal and fail closed when it is
missing. Table absence proves neither terminal completion nor quiescence for
retained effects; it cannot bypass terminal ownership reconciliation.

Research normalization preserves its immutable current-v1 reserved plan, exact
target-record CAS and unique lineage event. Under the existing changelog lock,
valid unrelated append-only events remain intact during apply, guarded read and
admission. Changed original prefix, target record or own event, duplicate own
event and uncertain partial effects remain conflicts. Recovery of a known
record-first partial write uses the same persisted observation and plan.

`run --resume-historical-normalization true` is a separate original-owner
continuation for one completed research observation with an already-reserved
`ObservedResearchRecordPlan/v1`. `inspect` returns machine-computed bindings for
the accepted baseline and receipt, original engine, original owner, action,
plan, observation, activation, source scope, and current Work/Ledger/Journal/
maintenance versions and raw target-byte bindings. The inspect and result
envelopes state `caller_identity_authenticated: false` and
`caller_authorization_required: true`. Inspection also binds
`original_operation_reference` to the retained accepted scope's
`attribution.pointer`; apply and resume compare that pointer with the inspected
request. It is a trace reference, not caller authentication or authorization.
`apply` requires that exact inspected request; `resume` uses the same request to
retry only an exact record-first or complete pair publication. The route reads
the original accepted configuration and engine through
`inspectHistoricalOwnerContext`, then acquires the existing changelog and
activation-history locks before the immediate Host transaction. That transaction
rechecks the original Work/Ledger/Journal/maintenance CAS and the producer fence
before safe asynchronous atomic writes. It compares raw bytes and rejects invalid
UTF-8. On failure, an existing beforeimage is conditionally restored only while
the current bytes still match the exact candidate. Newly created exact reserved
candidate bytes remain as resumable custody when the safe repository interface
cannot remove them; the route reports failure and does not claim that the
beforeimage was restored. A plan with an existing record beforeimage and no
changelog beforeimage is denied before publication because its mixed partial
state cannot be resumed safely. It does not update Work, Journal, lease,
artifacts or configuration, and grants no execution, owner disposition,
artifact credit or Runtime acceptance. Foreign bytes, altered lineage, changed
bindings and event-without-record state remain denied.

The pinned Bun launcher validates package metadata and the exact pin before
qualifying its current Bun executable or an absolute realpath executable from
PATH. Only an exact version is used. The normal Bun-hosted route requires an
already provisioned exact runtime and performs no Node/npm download fallback.
Explicit Node-owned compatibility callers retain their existing resolver;
explicit executable overrides retain strict checks. For
nested shell commands, the launcher uses npm's `.bin` directory only when the
alias resolves to that same pinned executable; otherwise it prepends the
executable's own directory. This supports npm's Linux `bun.exe` payload without
accepting a different Bun. Standalone runtime marker checks and child arguments
remain unchanged. Local tool discovery does not attest toolchain provenance or
guarantee offline operation.

Safe repository locks treat the requested path as the protected resource and
create an exclusive `.lock` sidecar, preserving any existing payload bytes.
On Windows, an acquisition-only opened-file identity mismatch or the precise
deleted-file `EPERM`/`stat` failure is reported as lock contention only when the
same pinned filesystem root confirms that the sidecar is absent. A present
replacement or a failed absence check preserves the original failure. The
original error remains attached as the cause; ordinary permission errors remain
denials. Existing callers retain their bounded retry policy; this classification
adds no retry loop or deadline. Once the protected callback starts, neither its
errors nor release errors may become retryable acquisition failures.
On Linux, sidecar names longer than 199 UTF-8 bytes use a fixed-size
`.vida-resource-lock-<sha256 of resource basename>.lock` name in the same
directory, reserving room for reclaim and quarantine suffixes within NAME_MAX.
Linux lock acquisition, stale-lock quarantine and release stay bound to opened
directory/file identities and fail closed on foreign or changed entries. A lock
that cannot be reclaimed denies a live contender before it acquires a
guard. Fresh creation owns the admission guard across exclusive creation and
owner-payload publication, then releases it before callback entry. A failed
admission cleanup withholds callback entry, closes unreturned descriptors and
retains unresolved lock/guard custody. A live owner PID is not stale-reclaim
authorization, including when its admission failed. Concurrent publication and
guard-release failures retain their primary-first causes.
Failure to acquire a release guard is reported as
`SAFE_REPOSITORY_LOCK_RELEASE_INCOMPLETE`; the exact lock remains in custody.
This is a release failure after the protected callback entered, never an
acquisition-only contention signal or permission to replay that callback. Finalizers
close their descriptors while preserving the physical lock and any live guard.
Failed restoration of a quarantined entry reports
`SAFE_REPOSITORY_LOCK_RESTORE_INCOMPLETE` with the actual cause and retains the
unrestored entry. A simultaneous operation failure and restoration failure
retain both causes. Stale-lock removal and guard release also preserve
simultaneous failures in
primary-first order with the primary as cause. A single failure keeps its exact
identity; an aggregate is not itself evidence of failed namespace restoration.
Recognized unresolved quarantine prevents new admission;
its presence does not establish a failed restoration or authorize cleanup or
callback replay. Before callback entry, observation reports typed pending
contention through the caller's existing finite read-admission policy. An orphan
remains blocked at expiry. After callback entry, pending quarantine instead
reports incomplete release; the callback result is withheld and cannot replay.
After successful unlink or directory removal, the cleanup state records the
physical removal before synchronizing the parent directory. A failed parent
sync reports the original error and uncertain durability; it cannot restore an
already deleted entry or claim that a quarantine remains. Callback results stay
withheld on a release failure. No power-loss durability or successful release
is inferred from the visible namespace alone.
The lock namespace change requires quiescence while upgrading cooperating writers;
it does not promise coordination with older processes still using the prior
in-place lock name.

Linux replacement stages and synchronizes complete bytes in a private sibling.
The attested descriptor-relative `renameReplace` publishes that file atomically;
raw readers see complete old or new bytes on successful publication. The
expected target identity and content are checked under the same `.cas.lock` as
cooperating writers. This is cooperative CAS, not a kernel conditional rename
against arbitrary same-privilege namespace changes. Directory listings remain
advisory and can include private siblings.

CAS locks use the same byte-bounded resource-lock naming rule. Private staging
and backup names reserve room for cleanup quarantine suffixes. Long target
basenames use a deterministic bounded sibling stem and a distinct backup suffix.
Recovery recognizes original and bounded backup names without confusing a
literal target basename with another target's bounded stem. Cleanup quarantine
names are also byte-bounded. Ambiguous custody remains fenced.

Private backup creation may use the native exclusive clone or, for supported
clone-unavailable errors, a bounded descriptor-to-descriptor copy. Copy fallback
never publishes partial bytes under the final target name. Writer exclusion
continues through owned staging cleanup and recovery; unresolved identity or
backup custody keeps the operation fenced. Shared directory traversal closes
owned descriptors on every component failure. FIFO existence probes are
nonblocking, while non-regular content reads still deny.
Before retiring an original backup, recovery reopens and verifies the restored
pathname against its descriptor identity and expected content; ambiguous or
substituted targets retain the original backup. These checks do not provide
physical fencing against noncooperating writers or a power-loss guarantee.

The Mastra adapter converts the exact physical database path with
`pathToFileURL`. Literal percent signs, fragments, spaces and Unicode therefore
resolve to the file checked by its existing inode fence. Tester evidence accepts
the declared Host-bound `sourceStore` input and still rejects unknown caller
fields or stale Source. A confirmed no-effect recovery retry checks the stored
proof, decision and renewed lease before returning unchanged state; it does not
consume another verifier, generation or CAS. UNKNOWN work is never reissued.

## Host integration direction

Supporting facts, accepted direction and remaining activation decisions are
recorded in `research/openai-execution-backends.md`; that evidence document is
not an additional architecture contract or a runtime research receipt.

The generic runtime keeps orchestration, policy, state and artifact authority
separate from host adapters. The current adapter uses available native session
tools and records their actual outcomes through the public protocol.

Core is the sole owner of lifecycle, state, rights and acceptance. Connector
work covers Codex SDK, App Server, Agents SDK and Agents API adapters; those
adapters normalize only issued effects and events. Plugin UI/MCP uses public
interfaces and owns no duplicate lifecycle ledger. These domains remain inside
the two products `agent` and `plugin`. Optional future providers neither delay
local package qualification nor activate provider execution or API billing.
The local package default remains built-in session tools. The connector public seam is not
yet implemented or verified and remains a GAP.

The target adapter sequence is OpenAI Agents API, TypeScript Agents SDK, then
Codex support around the same generic runtime. The beta Agents API provides
managed sessions, turns and events; the Agents SDK provides an application-owned
runner. They are separate execution surfaces, not alternate owners of our outer
workflow graph, HostState, authorization or acceptance.
[Agents API overview](https://developers.openai.com/api/docs/guides/agents-api/overview),
[Agents SDK](https://developers.openai.com/api/docs/guides/agents/sdk).

A backend adapter executes only an already-issued role action and normalizes
opaque session/turn/event/call references, status, output, artifacts and pending
actions. It maps actual terminal results into the issue/report CAS protocol;
idle status is not success and unknown effects are not automatically repeated.
An API required action is not attributable human approval. SDK approval
interruptions and runner state supplement the existing authority contract;
they cannot grant scope or user acceptance.
[Managed sessions](https://developers.openai.com/api/docs/guides/agents-api/sessions/manage),
[SDK guardrails and approvals](https://developers.openai.com/api/docs/guides/agents/guardrails-approvals).

API activation is not authorized by this roadmap. Owner decisions on credentials,
scopes, costs, environment and data handling precede enabling paid provider
execution. No SDK dependency or provider execution is implemented by this move.
The current standalone CLI does not call native session tools itself. Codex
local thread support is a future connector boundary; experimental App Server
support is not a migration prerequisite or a production guarantee.
[Codex SDK](https://learn.chatgpt.com/docs/codex-sdk),
[App Server](https://learn.chatgpt.com/docs/app-server).

T3 Code Workflows is an approved host adapter direction
([decision](decisions/host-integration/t3-workflows-adapter.md),
[research](research/host-integration/t3-workflows.md)). It is a parallel track
outside the target adapter sequence in this section and does not change that
sequence. The runtime works without T3; configuration enables T3 as the
executor, and then the configured stage sequence, which agent launches which,
roles, models and harnesses run through T3. In T3 mode the runtime only issues
and records actions and holds state; every agent action runs in T3 through the
bridge, the T3 connector adapter, and nothing runs on the native executor.
Writer actions (`mutation_scope: repository_source`) use the bridge's
single-dispatch path instead of the T3 `agent()` automatic redispatch; until
single dispatch is proven, writer stages wait. When the bridge can do it,
action records and status updates reach the runtime through the bridge: T3
workflow steps call prepare, `--issue-wave`, `--report` and the status update.
Profiles whose effects lie outside
Source (`tester`, `delivery`) also run through T3 once the repository's
no-retry rule for possibly completed side effects carries that exception; T3
may then repeat such an effect, and the repeated effect is UNKNOWN. When T3 is
enabled but its server is unavailable, no new wave is issued and HostState
holds the state; there is no automatic transition, and the owner may switch the configuration to native
manually only after actions issued through T3 are reconciled.
A T3 workflow drives the existing prepare, `--issue-wave` and
`--report` protocol for already-issued actions. Mastra and HostState keep the
stage graph, snapshot, CAS, ownership and acceptance authority; the T3 run
journal is derived execution state. Every
adapter dispatch path declares `dispatch_cardinality` as `at_most_once` or
`at_least_once`. An `at_least_once` dispatch path, or one that cannot prove a
single dispatch, receives only profiles whose `mutation_scope` is not
`repository_source`. T3
`agent()`/`agent.try` is `at_least_once` because T3 redispatches a cut-short
turn automatically. T3 is a connector adapter, not the native session tools
adapter: the adapter normalizes its observations, its native session handle
identifies the T3 run, and it does not inherit the trust of the orchestrating
session.
A T3 `ask()` answer is at most an auxiliary Decision input for the controller
that establishes authorization from the current conversation. It qualifies only
when all of these hold: the answer carries both `answeredBy` and
`answeredBySession` from the WS path; the session resolves in `auth_sessions` to
an interactive desktop, mobile or tablet device whose subject and method are not
CLI or MCP and whose client label equals `answeredBy`; the question carries in
its `data` or `title` the SHA-256 digest of the exact plan or artifact with its
work and scope, the chosen option requires a reason, the person echoes the digest
in that reason and the controller recomputes it and checks that it matches; the
controller copies the session row, the stamped value and the run, wait and token
into VIDA storage at the gate; `answeredAt` falls within the gate window and the
controller records the single use of the `(runId, wait, token)` triple; and the session is not
derived from the same run or its agents. It never establishes Runtime
acceptance. The adapter workflow file keeps one active version; T3 may retain the
previous version only to drain unfinished runs, and that version is removed once
it has no unfinished run. The T3 adapter is not yet implemented or verified and
remains a GAP.

## Settings direction

The user has approved the existence of a separate generic agent settings
section. It does not edit flows, roles or agents and cannot disable invariant
checks or grant permissions through a UI. Project defaults and allowed product
overrides are the intended precedence; directory configuration remains a
separate deferred requirement.

Candidate fields remain proposals: connection/version/status, bounded
concurrency/timeouts/retry, effective permissions, logging/redaction/retention,
runtime state/cache/temp roots, context budgets/exclusions, notifications and
health/provenance. Provider/model/credential controls are later work; no field
set or settings UI is implemented or approved by this document. Codex UI
preferences belong to its plugin adapter, not the generic core.

## Project and product skill catalogue

The repository owner requires skills to be recorded for both the shared project
and each configured product as official-documentation research is
completed. Attribution: the human request in Plugin owner chat
`01a0ef6f-c387-77a1-828f-54d4e91e3648` on 2026-09-30. Each catalogue entry
identifies its project or product owner, canonical skill source, primary-source
documentation pointers, applicable scope and evidence status: `discovered`,
`proposed`, `authored` or `verified`. Research discovery does not imply that a
skill has been authored or verified.

Proposed generic agent categories are lifecycle execution, ownership and
recovery, configuration and paths, skill selection, and connector contracts.
Connector research retains the official pointers in Host integration direction;
project-specific categories use their own current official research sources.
The generic agent remains independent of a Codex or provider execution adapter.
Generic runtime `SKILL.md` authoring and catalogue verification follow in a
separate scope after developer unblocking. VidaPowers source entries already
exist as project-readable documents under their product owner. Their repository
sidecar map does not register a runtime bootstrap command or instruction-registry
dependency. The Plugin owner maintains its product
requirements, behavior and acceptance in the three Plugin canonical documents.

## Delivery priorities and acceptance

The [runtime next-action queue](next-actions.md) owns current task status.
The requirements below retain their behavior and acceptance authority.

Select dependency-ready self-development batches by one prior qualitative
workflow/step/token estimate, with shared developer unblocking first and installed
dependencies preserved. Each whole verified engineering outcome requires an
exact qualified local system update without changing the current semantic
version before dependent next-batch effects. There is no separate achieved-
savings/OPT19 scoring lane. Detailed execution policy and assurance sequencing
have one owner: the development-lifecycle self-development protocol.

Acceptance requires actual native primary PATH discovery from an unrelated cwd
with external runtimes absent and first-run network unavailable,
package-owned resource reads, fresh initialization with exact project maps,
preserved owner settings on repeat initialization, and a genuine typed fresh
work intake without manual integrity values. Consumer migration requires
atomic/recoverable current-v1 repair and exact fenced retirement with unrelated
product data preserved. Static tests never close attributable Runtime acceptance.

Current Code evidence includes the full transferred source, public umbrella
discovery, package/consumer initialization access split and new-repository
reconciliation. Read candidate/installed versions and readiness from public
local-release state and current operation receipts, not a specification snapshot.
Selected external-package runs, consumer repair/rollback, final assurance and
installed Runtime acceptance require their own current evidence. Focused Source
checks do not qualify a complete release.
The future OpenAI/SDK/Codex adapters and per-product directory extensions are
separate planned work. The old executor-only repair does not prove general
configuration or storage relocation.

## Initial unissued Source continuation

An original attempt can need current Source before its first read-only wave.
Use a separate strict continuation contract for this case. Do not widen issued
runtime-code recovery or reinterpret an existing configuration-change proof.
The attempt must be unsealed INTAKE with no completed wave, issued action,
observation, reservation, Source attempt or unknown effect. Its initial wave
must remain read-only. Configuration, intake, Scope, Acceptance, allowed paths
and original attributable permission remain unchanged.

The runtime verifies the same owner and exact Work, Ledger, Journal and
maintenance versions. An expired execution-only claim needs a truthful
same-owner recovery in that atomic transition. A foreign or uncertain claim
blocks it. Current changes must stay within the accepted documentation paths.
Bind the actual qualified installed runtime and current scoped Source; caller
JSON does not establish qualification or authority.

Keep the original run, attempt, protected contracts and permission bytes. Retain
complete beforeimages in the continuation receipt. Project only the unissued
initial request against current Source. The first resume must validate the
retained engine boundary before consuming current observations. Later Source
preflight verifies original permission lineage and current Source and ownership
independently. Continuation grants no Source execution or Runtime acceptance.
This is target behavior; an installed public result must prove availability.

## Initial-source frontier code adoption

After initial Source continuation, a qualified runtime correction can precede
an unissued read-only prewriter. Use a distinct strict code-rebind request,
receipt and Host history record. Bind the initial receipt, same owner and run,
current Work/Ledger/Journal/maintenance versions, unchanged Source and config,
and independently verified parent/current native endpoints. Current canonical
runtime inventory is derived from the installed bundle. The parent inventory
must reproduce the exact stored Work code identity; new target files are not
invented as historical inputs.

The atomic recovery-control operation changes only Work runtime-code bindings
and Work/lifecycle revisions. Retain every other Work field, the full Journal,
Ledger, current action, completed prefix, lease and original permission. A sole
live or expired same-owner execution-only claim is eligible for this control
operation with exact resources and FIFO checks. Its lease stays unchanged;
the operation grants no Source or execution rights. After code adoption, the existing owner recovery operation
may renew the lease using the original permission lineage and the authenticated
current code inventory. No unknown action is reissued.

Current readers treat the initial receipt as an immutable ancestor. Host history
proves the permitted code-only descendant; actual installed bytes must match
the current Work binding. Existing active v1 records remain unchanged.
Preserved completed or no-effect Host attempts keep their original assignment
binding. Validate their exact ordered prefix against the rebind beforeimage;
do not reinterpret those attempts under the new runtime or allow a changed
terminal result. Later attempts retain the ordinary current-binding checks.

## Qualified code continuation after an installed update

For a paired release, the installed x64 native can emit the current installation
checkpoint without opening Host or changing the release journal. Use
`reconcile-artifacts --kind runtime-code --basis installation-checkpoint --mode inspect --project-root ROOT --repair-id OPERATION --successor-manifest MANIFEST --successor-install INSTALL`.
ROOT is absolute. OPERATION is the current local release operation ID.
MANIFEST and INSTALL are repository-relative references to the selected
target manifest and installer JSON. Preserve the returned JSON as the
`--system-update` input. It retains the installation observation, including
checksum casing. The unique qualification supplies the run and artifact IDs.
The current formation, registered and pending operation, selected target,
installer and native self-attestation must agree. This observation grants
neither Runtime acceptance nor permission to continue Work.

If either controller field `install_started` or `path_command` exists, require
both a started installation and the matching executable path. With both fields
absent, only a qualified Windows x64 publication in `awaiting_assurance` can
use the PowerShell adapter receipt. Resolve LocalApplicationData through the Windows shell. Require
`Programs/vida-agent/bin/vida-agent.exe` beneath it and its adjacent
`installation.json`. Reject alternate executable paths, links, duplicate keys, extra
fields and discrepancies in path, checksum or PATH ownership. The receipt
does not prove cleanup or an install action. Keep those as installer claims.
The full runtime payload must match the manifest.

The existing runtime-code owner exposes the additive `execution-continuation`
basis. It accepts a new qualified native package for the same quiescent Work
and attempt. Current Work/Ledger/Journal/maintenance versions, original owner,
sole execution-only coordination and FIFO must match. A live or expired lease
is retained. This operation does not renew it or acquire Source file claims.

Verify old and current native inventories independently, actual installed self,
the release owner's exact successful formation and the original protected
intake, contracts, permission and Source. Work Source and evolved Journal
Source remain distinct. Reject changed Source, config, unknown effects,
started actions, foreign owners and conflicting contenders. Core causal Source
patches require a separate supported Source transition.

For a first ordinary terminal adoption, derive the complete original executable
inventory from the qualified parent manifest. Match it to the admitted intake
and original Work code. Verify the original Source approval, terminal Engine
and Journal, completed writer custody, and passing focused reports. Use the
reported Source root if it differs from the Host root. An ordinary adoption
does not create a synthetic initial-source or configured-frontier receipt.

One Host transaction appends a strict qualified-code receipt and changes only
the three runtime-code bindings and Work/lifecycle revisions. It preserves the
Journal, Ledger, completed results, lease and historical receipts. Readers
validate historical receipts against their own code ancestor, then validate the
current code against the authenticated adoption history. Exact retry returns
the stored receipt. Plan/apply returns current versions and one next action;
it never reissues an action or grants Source rights or Runtime acceptance.

New receipts with settled assignment attempts retain the exact prior Work,
bound to the request's Work CAS and protected digest. Every retained attempt
must be completed or no-effect and remain byte-identical in later Work.
During descending history validation, earlier receipts restore the original
binding of older attempts; attempts completed between code adoptions retain
their corresponding intermediate binding. A present invalid prior Work is
rejected. Receipts without this field keep their existing strict envelope;
history is never rewritten to add custody retroactively.

Use the immutable receipt's Work revision as the code-history anchor. A code
adoption at that revision belongs to the receipt's current binding. Later
adoptions do not change its historical binding. Validate the complete ordered
history before selecting the ancestor; a revision anchor is not a waiver of
identity, protected Work or endpoint continuity.

A configured-frontier transition also separates code-history segments. Validate
the complete ordered prefix against its immutable prior Work and the suffix
against its successor. Bind both segments to the same attempt and native owner,
and reject a code adoption at the transition's own revision. An adoption before
the transition cannot replace the successor's runtime endpoint. All configured
Host, packet and engine readers carry this receipt boundary; filtering out old
history without validating it is forbidden.

Ordinary failed-prewriter recovery preserves the admitted runtime code and
does not create a code adoption or bridge between code-history segments.

Before adoption, `refresh` retargets the SAME prepared plan under its original
repair ID. It requires the prior request ID. Only the current runtime inventory,
manifest, installation/update references and native self-attestation may change.
Identity, attempt, owner, lease generation, parent endpoints, Source and all
Host/Journal/maintenance versions remain fixed. No schema or repair is replaced.

Apply and refresh hold one shared plan-owner lock. Refresh uses the existing
Host artifact mutation transaction and SQLite writer fence through publication.
The guarded mutation preserves the original body/commit error when rollback
succeeds. If artifact restoration or SQLite rollback also fails, it retains the
ordered original and cleanup failures in one AggregateError with the original
cause. SQLite rollback is still attempted after artifact restoration fails;
the connection remains reserved until settlement, and a failed SQL rollback does
not establish closed transaction custody or authorize another writer.
The synchronous working-artifact boundary preserves primary and restoration
failures with the same ordered aggregate and original cause; successful cleanup
rethrows the original value unchanged, including a thrown undefined.
It checks current versions, quiescence, the sole same-owner execution-only claim
and absence of an adopted successor. It retains the exact prior UTF-8 plan
bytes in request-ID history before the atomic active-plan replacement. Check
plan/history bytes, Source and native endpoints again after replacement, before
committing the guard. A failed publication restores the prior plan only while
the active bytes still match this refresh's postimage. Preserve foreign drift.

An interrupted retry accepts only the exact old request or refreshed request
with matching retained history. Revalidate Host, Source and native endpoints
under the same writer fence, including when replacement already succeeded.
Reject unexplained drift and adopted successors. History and separate file
publication do not form one crash-atomic SQLite/filesystem transaction. Refresh
changes no Work, Ledger, Journal, Source or lease and grants no operational rights.

## Completed Source report recovery

An already-executed Source action can retain an uncommitted completed report
after its lease expires, including across a runtime update. Use one strict completed-report
recovery operation for this case. It records the original action; it never
reissues the writer or treats a stale lease as permission for a new Source effect.
This is current target behavior; public installed results must prove availability.

Bind the original Work, attempt, owner, issued action, Host reservation and
approval to the exact report. Verify trusted same-thread controller evidence of
actual completion and quiescence, the actual scoped Source difference, and fresh
Work/Ledger/Journal/maintenance versions. Caller JSON alone does not authenticate
a tool invocation. A missing terminal proof, another unresolved effect, foreign
ownership or an earlier conflicting FIFO entry blocks the transition.
The trusted active session/controller owns observation and same-thread custody
under attributable human intent. Its transferred command/report records are
bounded consistency evidence, not a new caller authenticator. Standalone
invocation without that trusted session context does not establish this boundary.
The retained Source ticket and its exact claim must both be expired. A live
writer uses the ordinary report path.

The existing Host transaction owner completes only that attempt and approval,
persists its exact report and evolved Journal Source snapshot, releases the stale
Source ticket and claims, and creates only an execution-only ticket for the same
owner. Do not reacquire file claims through the paused-Source resume helper.
Retain the original run, protected contracts, intake, Source permission and Work
Source revision. The receipt preserves original code and reservation attribution
for the already-executed action. Bind qualified current runtime code only for
future execution; verify old and current native inventories independently.

Readers join the immutable receipt, completed Host attempt and current/completed
Journal observation after ordinary workflow advancement. The next normal wave
may contain multiple read-only validators; it is not the unique initial frontier.
Later expired execution-only ownership follows the existing same-owner Host
rebind chain. Retain the original Work scope separately from the evolved Journal
snapshot, and require the exact completed Source result before that recovery.
The exact single-item accepted Source-report wave may recover its expired
execution-only lease before ordinary engine advancement. Its reservation,
completed Host result and retained receipt must match. Recovery preserves the
Journal payload and never repeats the writer or report. Mixed, pending, failed,
unknown or research-exposed waves remain ineligible. The ordinary next run
advances the same Mastra run after recovery.
Later lifecycle preparation may append references through the existing Host
admission rules. Recovery readers preserve every anchored reference by identity
and content, including the existing typed feedback-consumption transition.
They do not require the entire reference list to remain unchanged.
Return current CAS and the supported next action without issuing it. Recovery
grants no Source file ownership, task acceptance or user Runtime acceptance.
An exact completed retry returns retained evidence; altered or uncertain effects
remain denied. Keep existing active v1 contracts unchanged.

## Distribution, recovery and evidence boundaries

Verification subprocesses consume any finite enclosing caller/host/case budget,
including setup and prior operations; ordinary phases have no implicit total
deadline. Cleanup preserves the
reporting half of the existing reserve; a spent allowance records unknown
termination without another cleanup effect. Child return, cleanup allocation,
cleanup execution and whole-command duration are independent observations.
Operating-system delays may exceed an allocated deadline and never establish
successful termination. Unknown children retain their mutable fixtures and block
reuse or teardown. The verification policy and command inventory remain owned
by [TESTING.md](../TESTING.md).

Native exclusive creation reuses one initialized Root promise while validating
the first construction and each actual effect. Package attestation and original
root identity are checked after the creator caller's await, immediately before
native mkdir/create dispatch without an intervening JavaScript await, then
again after completion. Reusing the Root never caches attestation or grants
Host/work authority. Parent, path, byte, reparse, hardlink, collision and provider
durability/containment checks remain required. Wrong-platform provider
preparation returns unavailable before loading; libc inspection belongs only
to Linux target selection. Simulation, Source timings and successful local
Windows controls do not establish native target or Runtime acceptance.

Asynchronous CAS replacement and exclusive locking also reuse this Root. They
retain the original fresh package and root-identity checks before and after
awaiting it, before dispatching the lock or replacement helper. A cached native
binding is not current attestation. Drift during the await must deny entry
without changing payload, creating a lock sidecar or invoking the callback.

Windows replacement requires regular single-link files. It records target and
staging descriptor identities, reopens both paths before rename, and verifies
the result against staging after rename. Use integer-preserving file identity.
Same-byte substitution is a conflict. Failure after rename dispatch remains
UNKNOWN; keep staging custody and never delete a substituted path during cleanup.

Descriptor simulation preserves the Linux production contract while adapting
Windows flush access only inside owned test fixtures. Temporary writable handles
require physical containment and the same private regular-file identity and
must close after the flush. Simulation cannot grant native durability evidence;
its verification contract remains owned by [TESTING.md](../TESTING.md).
The intentional directory-synchronization simulation applies only to a directory
descriptor; a mapped directory cannot suppress a regular-file identity check.

The Source reaudit findings apply to their recorded snapshot and must be
revalidated against current Source. Merged Linux portability changes are Source
evidence, not Windows or installed release acceptance. Native standalone remains
the target distribution; until its tracked implementation and target-specific
qualification exist, normal npm packaging describes only the implemented SDK
compatibility payload and verifies that payload. An absent native builder cannot
be a working default prepack dependency or be replaced by an unverified archive.

SDK package verification selects the exact Bun pin before artifact validation
or package preflight execution. Node/npm engine declarations describe SDK
consumer compatibility; they do not require those tools on the formation host.
Malformed declared npm ranges remain denied. Bun packing runs the supported
lifecycle scripts. A shared archive reader derives regular-file inventory,
sizes and full integrity from the produced archive, checks its manifest identity
and rejects unsafe or duplicate entries. It does not parse human CLI summaries.
Existing SDK payload-byte checks, no-replace publication, ownership and cleanup
remain required; tool selection does not establish freshness or Runtime acceptance.

The projected SDK command map contains only its required prepack verifier.
Repository test, coverage, mutation, lint and build commands remain in Source;
their tests and quality-only tooling are omitted from the SDK projection. Keep
maintained public exports, declarations, runtime resources and the verifier's
own local closure. Source and SDK reuse one candidate-preflight policy helper;
SDK verification calls it directly without relying on a Source script.

SDK formation captures a finite Source/configuration/schema/build-tool closure
once through the same bounded byte reader as quality capture. It performs no
test discovery. Declaration emission and both Bun builds consume that one
materialized tree, with the exact Source-selected Bun. The installed TypeScript
CLI emits declarations under Bun with the existing compiler options. The receipt
distinguishes the declared Node consumer engine from the executed Bun runtime.
The receipt
binds captured input/output bytes, version and virtual runtime entry; external
dependency bytes remain a declared trust limit behind captured manifest/lock.
The bootstrap builder executes from Source, as a captured declared tool input;
this is cooperative Source custody, not isolation from concurrent hostile
same-user writers. Preserve the four published JS names and public guards.

Create the SDK output directory exclusively and expose only captured output
bytes through exclusive file creation. Check output bytes and owned directory
identity and complete known owned cleanup before exposing the completion receipt
last. Interrupted partial outputs remain retained; staging remains until known
owned cleanup completes. No receipt means no completed
formation. This is not atomic activation or crash-durable Runtime acceptance.
Do not overwrite a foreign output directory or replay an uncertain formation.
Development-test SDK formation has one internal readiness owner shared by full
and focused coverage. It receives the existing capture's complete SDK formation
input projection. Reuse requires a valid product or test-only receipt, pin, manifest and
all declared output bytes to agree; missing or stale output causes one bounded
local formation from those captured inputs before image publication or test
launch. Publication serializes dist, validates the complete candidate and retains
prior and failed outputs. An unknown producer keeps its ownership fence. The
test snapshot joins the receipt to its own captured formation inputs and emitted
JavaScript; checkout dist alone is not qualification evidence. Already formed
images never refresh their SDK. This development path needs no external CI or
artifact service, runs no suites during formation, and grants no native delivery
or Runtime acceptance. Native release CI retains its separate owner and evidence.

Runtime initialization retries bounded lock-acquisition contention on Linux and
Windows, rereading the receipt under the acquired lock. Once the protected
operation starts, an error is returned without retrying its possibly completed
effects. Pending-to-bound receipt identity and source CAS checks remain required.

Research-wave local preparation and possible external exposure are distinct.
Durable issue identities precede preparation; recovery retains the same issue,
work and journal identities. A durable exposure barrier must precede returning
any issued action. Within a preparing wave, the CLI persists each activation
before reserving the next. Recovery verifies earlier uses against their
committed history prefixes. Only the last reservation can need a write,
and it still requires the exact preimage or exact completed file.
Once output may have escaped, null observations do not prove
no external effect and never authorize redispatch. Legacy incomplete preparation
is recoverable only through an explicit operation proving the whole original
wave could not have been exposed; otherwise it remains uncertain.

Tester reports currently provide cooperative report consistency bound to the
observed tester action and current source bytes. They do not attest execution of
an expected subprocess suite. Public delivery projections must distinguish the
tester-reported verdict from verified test execution; stronger automated
execution-proof assurance requires a trusted execution boundary and cannot be
manufactured from another caller-controlled exit code or reference.

The reported SQLite corruption incident has no available frozen DB/WAL/SHM or
reproducer in the supplied attachment. Its cause is unlocalized; no database
repair, data deletion, or successful causal fix is inferred from Source changes.

Workflow compilation validates the effective graph after risk filtering, before
opening or starting Mastra: at least one assignment must remain, required stages
and declared terminals must survive, and consumed artifacts need effective
producers. Each effective post-write assignment that produces
`ValidationReceipt/v1` uses a distinct role within the compiled workflow.
Compilation rejects duplicate effective roles before execution. Filtering
preserves each original assignment index. An empty or incomplete graph is a
typed block, never a successful no-op.
An absent or empty stage/assignment `risk_flags` list is unconditional; a
nonempty list requires at least one matching effective risk flag. Empty filters
cannot remove the otherwise valid read-only Source planner.

Public session actions carry a versioned resolved profile bound to the current
configuration: model, reasoning, execution mode, mutation scope, resolved tool
and egress policy, and configured skill references. This projection declares
requirements; `enforcement_status: not_asserted` does not certify native host
capabilities, sandboxing or actual policy application.

Current strict implementation scope supports the ordinary typed research result
and synthesis normalization path. Undeclared `research_mode`, `answer_only`,
`save_document` and associated output hints are not supported public scope
fields. Strict schema validation rejects these fields; the ordinary typed normalization
path remains the single supported contract.

## Configure plan input

Public `configure apply` captures plan files with a 32 KiB limit before UTF-8
and JSON decoding. It validates the supported plan schema and re-plans from
current state before target effects. Setup input is also capped at 32 KiB.

## Executor model configuration

For an existing `AgentRuntimeConfig/v1` project, `configure plan --project-root ROOT --executor-model MODEL`
plans a change to `agents.profiles.executor.model`. The v1 plan shows the current and requested models in
`changes.executor_model.from` and `changes.executor_model.to`. Other plans omit this field. Apply compares
the entire supplied plan with a fresh plan before writing. The binding covers the exact config and receipt
beforeimages and the target YAML. The target replaces the executor model scalar and preserves all
other YAML bytes. The operation refuses mixed setup, product, grant and relocation inputs.

`configure apply --project-root ROOT --plan PLAN --executor-model MODEL` and
`configure resume --project-root ROOT --operation OPERATION --executor-model MODEL` require the exact model
from the original operation. A missing or changed value, stale binding, unsafe ownership or unrecognized
afterimage refuses before effects. Recovery rederives the target from the captured beforeimage and reconciles
the existing pending operation by its original identity. The existing exclusive init/config admission,
receipt provenance, compare-and-swap and UNKNOWN rules apply.

The configured model becomes the requested model for a future admitted executor action. The actual provider and
model used by that action require observed launch evidence.

## Host-present pending-receipt configuration adoption

The `host_present_pending_receipt` route used strict Request, Plan and Operation
v3 artifacts to adopt an approved model and explicit local identity map for a
legacy Host with a valid pending receipt. The approved single-version decision
retired this route. [Runtime configuration decision](decisions/configuration/runtime-config-single-version.md)

Strict v1/v2 meanings and replay remain unchanged. A bound/foreign/missing receipt,
unsupported storage, relocation, grants or ambiguous attribution refuses. The
project-upgrade existing-storage refusal and legacy DB layout remain intact.

The plan binds exact config and receipt before/target bytes, current preserved
AGENTS/sidecar/policy outputs, old output/template provenance, executing runtime
closure and project/DB/path/parent identities. The target receipt records
`adopted_existing`; it does not claim that current outputs were freshly generated.
Explicit plugin-to-codex conversion changes current local references only; provider
IDs/tenant/namespace metadata and stored WorkIdentity/history remain unchanged.
Old work gains no continuation authority.

Effects require recorded-token native Host maintenance and observed quiescence,
closed connections and typed exclusive init/config admission. The immutable intent
precedes native acquisition and effects. Apply/resume reconcile exact before/target
images, rederive receipts and CAS progress; third states retain UNKNOWN and the fence.
Fresh acquisition requires pristine beforeimages. Native release follows verified
config/receipt/output/runtime/history closure; archive follows observed release.
Same-operation lost acknowledgements retain their persisted identity and outcome.

The completed-Source-workflow suspension SDK owner proves terminal success from
the persisted journal, authoritative accepted Source reservations and configured
readonly validation/test/delivery observations. It checks current cfg/identity,
Work/Ledger/Journal CAS, native session/claim and maintenance generation through
the existing suspension core. Expiry proves nothing. Exact already-recorded release
returns the same suspended result without mutation, reacquisition or new rights;
foreign, substituted, mismatched, pending, failed or UNKNOWN workflows refuse.
This releases only that old execution ownership; adoption separately observes
current quiescence. Source, delivery, actual init and user Runtime acceptance
retain distinct evidence.

A distinct current-config terminal-ownership disposal contract uses strict
`TerminalOwnerReleaseRequest/v1` through the existing run/suspension owner.
It does not relax the completed-success predicate above. The corrective Source
predicate binds current consumed authorization, base/engine/correction generation,
the configured develop/validate/test subset, actual persisted engine and journal,
durably accepted Source reservation/results, two typed passing Code outcomes and
a terminal typed tester outcome. A failed tester and suspended engine remain
failed/suspended. A subset ending at test does not fabricate delivery. Started or
uncertain Source effects and missing issued outcomes refuse. Source drift invalidates
affected byte-bound qualification, not a durable accepted completion used only to
dispose old ownership.

The `ordinary_completed_writer_failed_test` predicate binds a durably completed
ordinary writer, the passing configured Code observations and a typed tester FAIL
at the suspended engine frontier. The original and current configuration digests
must agree. The exact execution-only ticket and claim must have expired. Inspect
reports the historical and current scoped Source digests and their drift. Apply
rechecks the inspected Source bytes and Host versions before releasing that owner.
Work becomes suspended with the original phase and failed Journal preserved.

The observed-terminal legacy readonly predicate joins the original issued
action/request/configured readonly rights, original dispatch and full frozen
brief/history with attributable builtin terminal task/thread observations. Require
the exact run/child/parent/native-session lineage, no active run, pending child,
question or approval, and retained final content. Official-doc egress is not
no-egress. Missing, running, foreign or substituted provenance refuses. Retain the
original native journal as UNKNOWN: disposal creates no reported observation,
research activation/acceptance or successful work result. A stopped safety refusal
is preserved and its denied operation is never retried. These Root observations
are cooperative consistency evidence, not provider authentication or native
TestEvidence.

Inspect/apply use nofollow captured reads: request64KiB, original cfg and each
evidence file1MiB, fatal UTF-8/JSON and strict version/field validation. Inspect
freezes current cfg/accepted authority, corrective authority or readonly provenance,
engine, original bytes, exact ticket/claim/generation and Work/Ledger/Journal/
maintenance CAS. Apply rechecks them and releases only that owned ticket and claim
through the existing atomic owner. Preserve journal, phase, results, history and
old IDs. Exact original apply bytes return the same recorded suspended result
without mutation/reacquisition/new rights; changed bindings or a third state refuse.
Global native maintenance quiescence and fresh adoption consent/CAS remain separate.
