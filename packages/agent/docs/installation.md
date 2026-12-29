# Agent installation

Owner: agent maintainers. Class: derived installation guide.
Sources: [system specification](system-specification.md), [package declarations](../package.json), [Bun pin](../.bun-version), [public command](../bin/vida-agent.ts), [initializer](../bin/init.ts).

Public agent delivery is one native executable with embedded pinned Bun.
No external Node/npm/Bun or first-run download is needed. SDK/npm packages
remain library interfaces and are not an alternative CLI installation.

The [development lifecycle](../instructions/development-lifecycle.md#formation-and-installation-policy)
is the single owner of formation and installation policy. This guide supplies
commands and destinations. There are no test suites, repeated development
reviews or per-install documentation gates in this contour.

For changed Source, publish the exact reviewed inputs before CI formation.
Use the resulting build provenance, target and byte-integrity metadata for
the selected artifact. An unchanged artifact needs no new build or Git effect
solely for installation. Preserve original operation and failed/UNKNOWN history.

The delivery sequence is: select the default next PATCH before final Source
checks; publish the reviewed Source packet; run one `publish: true` Actions run
for assurance, both native builds and publication; then download the public
`install-windows.ps1` and run `-Action install` for a fresh command or `-Action update`
for an existing installation, without a Source override. Reuse
current checks and independent review, the installer's structured version/hash
postchecks, and observe effective PATH once. Resolve the required installed
instructions with the public `instructions --path NAME` command.
Windows allows 15 minutes for the latest release executable, five minutes per
metadata file and 60 seconds per network read.
Formation and installation do not establish user Runtime acceptance. Historical
pending operations retain their own journals and recovery requirements; this
guide does not declare a particular old operation active.

Publication admission uses the actual successful, Source/workflow-bound Linux
assurance job before native formation, including recovery. Its retained assurance
receipt and JUnit are audit evidence, not a second admission proof.

Linux uses the published `install.sh` with Bash and system utilities. It verifies
the selected release checksum and installs the native executable without jq or an
external language runtime. The executable download has a 15-minute deadline
and stops if throughput stays below one byte per second for two minutes.
Checksum and manifest downloads keep their two-minute deadlines.
On an exact repeat, it verifies the published
manifest and asset availability, then validates the owned executable and its
receipt in place. CI retains its external-install result for the exact
published release. [Runtime next actions](next-actions.md) records remaining
native platform and workflow qualification.

Windows uses one maintained PowerShell adapter and the fixed current-user
Programs/vida-agent/bin command. It retains a previous binary only during the
recovery window, then removes exact owned previous files after success. It
preserves project configuration, DB/WAL/SHM and npm shims. Version/byte/PATH
observations record installation; user Runtime acceptance is separate.

On first use, standalone commands report cache preparation, unpacking,
verification, and publication on stderr. A cache hit stays quiet after
successful verification. Set `VIDA_AGENT_STARTUP_DEBUG=1` to include phase
durations and resource counts, including on a warm start. A startup failure
identifies the failed phase and a short reason. Command results remain on
stdout.

## Source development controller

Source-only development may use the package-owned prepare/inspect/verify and
controlled-execution seam after actual qualification of an immutable current-
candidate package root outside editable Source. Logical bundle configuration
remains `packages/agent`; target YAML/state/identity and source-write scope remain
unchanged. This is not native installation, a global PATH change, a production
selector switch or user acceptance. Preparation rejects targets with an active
selector; general consumer controller use is unsupported. A copied package alone
is insufficient, and installed older releases are not a fallback. Use the actual
implemented public interface and qualification evidence rather than inventing
command arguments from this guide. Drift or wrong package/pin/dependencies rejects
execution; no controller readiness is established by this documentation.
The owner-authorized native Source bootstrap fallback and its evidence boundaries
are specified in the lifecycle; fresh controller qualification is needed when
controlled execution is used, not for each bounded causal Source edit.

## SDK library and Source tooling

SDK exports and declarations remain maintained for in-process integrations.
Source build and package tools use the package-selected Bun, while public
agent installation uses only the qualified standalone executable. Do not install
the SDK/npm archive as a substitute for that executable.

The Source builder and verifier form and check the executable from current
inputs. Package qualification is successful formation provenance, declared Source and
version, target platform and exact artifact integrity. The lifecycle instruction
owns this policy. Formation and installation do not run test suites or repeat
development reviews. The Windows workflow publishes the six formation files and
an archive/result metadata artifact with the native-build profile. A historical
seven-check profile keeps its original declared requirements.

Use the maintained PowerShell adapter for physical Windows delivery. It selects
the latest GitHub release when `-Source` is omitted, or accepts a selected
EXE/ZIP or direct HTTPS URL. It checks manifest bytes when present and
replaces the fixed command with a transient previous copy. Observe installed
version/bytes and effective PATH. Preserve uncertainty before retry. Qualification
and installation do not grant user Runtime acceptance or consumer initialization.

After a replacement error, the Windows adapter compares the executable and
receipt with their original and staged hashes. It can restore an original
that moved to its backup before the error, even if the target is now absent.
Rollback verifies the restored bytes and keeps the candidate for inspection.
Conflicting bytes leave the recovery files in place for reconciliation.

The final native delivery manifest must bind the exact qualified asset, target,
destination, PATH ordering, prior-install preservation, rollback and postchecks.
Installation records the selected installed bytes, version and effective PATH. No test suite or prerequisite probe runs.

The installed package root comes from the running module; the explicit consumer root anchors YAML, product paths and operational state. Schemas, templates, instructions and agent code stay in the package. Initialization accepts unique, normalized, non-overlapping product mappings. A lone project ID is shorthand for the monoproject root. Repeated initialization preserves existing files; adopting an existing configuration uses `--reconcile-existing` without copying templates over owner values.

The repository Source contains strict `clean-init plan|inspect|apply|resume|retire`
routes for the legacy YAML, gate-only contour. `plan` and `apply` accept an
optional `--executor-model MODEL` scalar that the journaled plan binds and the
witnessed initializer writes as `agents.profiles.executor.model`; `apply` must
repeat the exact planned value and `resume`/`retire` take no flag. The witnessed
initializer also restores the archived configuration's integration providers and each
project's delivery group and path overrides when it regenerates
`agent-runtime.config.v1.yaml`. Publication
refuses existing
`.vida` product data and an absent or unsafe configured Host database file
before pending state. Check the
[canonical delivery state](next-actions.md#current-delivery-state) before using
an installed clean-init route. Source presence does not establish delivery.
The [Task 3 record](plans/runtime-project-model.md#task-3--clean-initarchiverepair-effect-owner)
binds implementation and verification evidence; this installation guide keeps
the procedure rather than another task/version status copy.

## Full product model input

The init/configure Source interface accepts `--product-model SETUP_FILE` or its
mutually exclusive alias `--input SETUP_FILE`. Verify the delivered command's
help before use; Source implementation alone does not establish installed support.
The bounded UTF-8 JSON/YAML file has only `projectRoot`, `model`, `reconcile` and
optional `legacyProjectIdMap` keys. Its maximum size is 32768 bytes. `model` is a
complete `ProductModel/v1` value including `schema`, `version`, repository values,
all products and explicit document/work paths. A standalone approved model YAML
is not the setup envelope. The setup file is operator input, not another stored
runtime configuration or automatic activation of a proposed file.

```yaml setup
projectRoot: C:/workspace/example
reconcile: false
model:
  schema: ProductModel/v1
  version: 1
  repository: { repository_id: example, prefix: EXAMPLE }
  projects:
    - project_id: app
      title: Example app
      prefix: APP
      project_root: .
      code_selectors: []
      documents:
        root: docs/wiki
        index: docs/wiki/index.md
        requirements: { root: docs/requirements, areas: {} }
        research: docs/research
        decisions: docs/decisions
      work_items:
        storage_root: work
        enabled_types: [TASK]
        hierarchy: { mode: any }
```

These are example choices, not defaults. Use the approved values for the consumer.
Run `vida-agent init --product-model SETUP_FILE`. Complete input never prompts.
Missing values use an interactive terminal; prompts go to stderr and the JSON
result goes to stdout. Without a TTY, incomplete input returns `input_required`
before initialization. Invalid input and cancellation leave the target unchanged;
cancellation exits 130 and refusal/missing input exits 1. Explicit CLI/file values
must agree. Do not mix a model input file with legacy `--repository`/`--project`
flags. Complete legacy initialization arguments remain supported.

For configuration, `vida-agent configure plan --product-model SETUP_FILE` uses
the same reader and existing operation owner; init-only `reconcile` is optional
and does not grant configuration effects. Save the exact returned v1/v2 public
JSON plan, then use `configure apply --project-root ABS --plan PLAN_FILE`.
Apply derives the plan again before effects. Resume uses the same setup/model,
grants/moves and `--operation OPERATION_ID`. Existing pre-Host eligibility,
consent, receipt, journal/CAS, UNKNOWN and recovery rules below still apply.

Use `vida-agent configure --help plan` or `vida-agent clean-init --help inspect`
to list the options for a specific mode.

## Update execution profiles on an initialized Host

Check the [current delivered version](next-actions.md#current-delivery-state) and
its `configure --help` for support. Author repository-relative target YAML.
The profile target accepts `model` and `reasoning` changes for the executor and
the correctness and requirements reviewers, and `reasoning` changes for an
existing architect profile. Resolve exact existing owner rights before planning.

```text
vida-agent configure plan --project-root ABS --profile-target TARGET_YAML --operation profile-config-ID --actor ACTOR --instruction-ref REF
vida-agent configure apply --project-root ABS --profile-operation profile-config-ID --approve-plan PLAN_DIGEST
```

Use the returned `plan_digest` for apply. For an already authored allowed
change, plan with `--profile-target agent-runtime.config.v1.yaml` and
`--profile-baseline ACCEPTED_YAML`. Apply in that mode reconciles the receipt
under maintenance. An interrupted operation uses `configure resume` with the
same root, operation and approval. See the [system contract](system-specification.md#profile-changes-on-an-initialized-host).

## Dispose exact terminal ownership before adoption

The terminal-owner extension is delivered in 0.1.20; the [current delivery record](next-actions.md#current-delivery-state) binds its published and installed bytes. Use that verified delivered build. Source presence alone does not provide installation evidence. The
[canonical contract](system-specification.md#host-present-pending-receipt-configuration-adoption)
separates ownership disposal from successful work and actual Host quiescence.

Prepare the strict `TerminalOwnerReleaseRequest/v1` in the evidence store. It
contains `kind` (`corrective_source_frontier`, `observed_terminal_readonly`,
`completed_source_workflow` or `ordinary_completed_writer_failed_test` on a
build that supports the selected kind),
exact `identity`, `attempt`, `userRequestPointer` and `requestIntent`. Readonly
requests also contain five path/SHA256 refs: `originalIssue`, `originalDispatch`,
`frozenBrief`, `currentTask` and `currentThread`. Use the original baseline cfg;
corrective disposal requires that cfg to equal the current accepted cfg.
Completed Source disposal requires a terminal successful workflow and an exact
expired execution-only lease. Its accepted baseline may differ from the current
unified config only in the executor model.

For readonly disposal, retain the original brief or its complete originating
thread history. The brief must contain the exact issue, action and Work IDs
and one attempt field matching the request. The field starts on its own line
or after a semicolon, for example `attempt 1`. Never rewrite captured evidence
to make it pass. Task and thread must agree on the terminal status and model.
The last assistant message for the dispatched run must match the task summary
in full. A truncated message or an earlier matching message cannot qualify.

Ordinary failed-tester disposal requires a completed writer, passing configured
Code validation, a typed tester FAIL and the originating suspended engine.
Use the unchanged accepted configuration and the expired execution-only owner.
The inspection includes the two scoped Source digests and the observed drift.
Apply rechecks those bytes and leaves the tester FAIL and Journal intact.

`vida-agent run --release-terminal-owner true --mode inspect --project-root ABS_PROJECT_ROOT --native-session-handle ORIGINAL_HANDLE --baseline-config .agent/work/OWNER/baseline.yaml --request .agent/work/OWNER/request.json`

Inspect has no effects. Save its exact returned `request` field, including the
frozen `inspection`, then invoke the same flags with `--mode apply`. Reuse only
those exact original apply bytes for recorded replay. A fresh inspection or a
substituted file is not authorization to reacquire rights. Request size is64KiB;
the original cfg and each evidence file are bounded to1MiB. Unknown fields,
invalid paths/encoding, stale cfg/authority/evidence/CAS and active Source effects
refuse. Preserve FAIL/UNKNOWN, safety refusals and the original journals. Never
retry the old worker to obtain disposal evidence. Adoption still requires fresh
consent/currentness/CAS and observed global native maintenance quiescence.

## Configure a consumer before Host use

Version 0.1.8 introduces `configure plan`, `inspect`, `apply` and `resume`.
The public 0.1.7 installation does not provide this qualified route.
Before using it, identify the
actual executable with `vida-agent version` and verify its delivered command
help and installation evidence. The running installed bundle supplies the
configuration bundle; no operator bundle selector is passed to `configure`.
An existing runtime selector continues to govern work admission and must select
the installed bundle with its required cutover evidence.

The configuration route is pre-Host only: no Host database and either no
initialization receipt or a valid receipt with pending workspace binding. A
bound receipt, active ownership, ambiguous ledger or unknown observation
denies it. Pending-receipt adoption requires matching executing-bundle template
hashes; changed old templates are unsupported and denied. The pending receipt
remains owned by the initialization owner; configuration preserves its identity,
provenance and timestamp. Existing team access remains unchanged unless an
explicit `--allow-project TEAM=ID` grants an existing team a desired project.

Run `vida-agent configure plan --project-root ABS --repository SLUG --project
ID=ROOT` with every desired mapping in order. Optional repeated `--allow-project
TEAM=ID` grants access; optional repeated `--move-project ID=OLD:NEW` declares
relocation and the corresponding `--project` names the new root. Relocation
requires an existing empty destination on the same volume and the supported path
profile. Files move without replacement under the frozen journal; directory
ownership is not claimed and source directories are retained. Plan counts are
projections. Inspect the redacted JSON plan, save its exact UTF-8 bytes to a
regular file, then use `vida-agent configure apply --project-root ABS --plan
PLAN_FILE`. `--move-project` is accepted only by plan and resume, not apply.
For an uninitialized consumer, complete and archive configuration before a
separate strict `init`; do not fabricate initialization provenance.

Use `vida-agent configure inspect --project-root ABS` to observe pending status.
For recovery, use `vida-agent configure resume --project-root ABS --repository
SLUG --project ID=ROOT --operation OPERATION_ID` with the exact planned mappings,
grants and moves in their original order. Resume follows the frozen operation;
unknown effects stay fenced, and an exact archived completion can resolve a
lost acknowledgement. Do not retry an uncertain effect or edit receipts by hand.
Configuration completion and installation remain separate observations from
attributable user Runtime acceptance.

For Source tooling, provision the exact Bun package pin before invoking commands. The default launcher qualifies its running Bun and performs no Node/npm download fallback. Explicit legacy Node-owned compatibility callers remain separately scoped. Node/npm engine declarations describe SDK consumer compatibility. Declarations use the locked TypeScript CLI under Bun. The transpiler cache stays outside the package. These development operations are not a public installation route; dependency installation can still download packages. The delivered executable supplies its own pinned Bun and qualified resources.

Neutral configuration uses local integration metadata for the explicit product set. Real provider, tenant, namespace, credentials and paths remain project-owned data. They do not select identity or grant authority.

`vida-agent scope --project-root /absolute/consumer --repository example-repository --project plugin --path products/plugin/docs/system-specification.md` derives a typed current source snapshot. Pass returned typed bindings through supported work operations; never calculate or invent integrity values. A snapshot is not a source-write grant or accepted scope.

The pre-Host configuration route above can adopt the executing bundle within its eligibility and template constraints. General copied-bundle repair for an already bound consumer remains a separate capability.

Research-record repair uses validators, Ajv/YAML dependencies and schemas from
the executing package root. The explicit consumer root owns artifacts; a copied
consumer `vida-agent` directory or alias fallback is unnecessary. Installation
and testing state is read through the actual release operation and public checks,
not inferred from the guide's existence.

The initialization receipt includes a deterministic `workspace_id` derived from
the configured repository identity and the physical canonical project root. It
is a checkout boundary: alternate spellings of the same canonical root reuse it,
while another clone has a different value. Runtime state uses this bound
workspace identity, not a caller-provided workspace value.

For Source dependency tooling only, a failed prerequisite or dependency check never delegates initialization. Downloads or node_modules changes can remain after failure; a later initialization failure does not undo development dependencies. The Source bootstrap requires the exact provisioned Bun and does not attest that toolchain. These development prerequisites are not requirements for the standalone agent. Filesystem checks reject linked bundle ancestors and input files but do not provide atomic containment against a concurrently hostile filesystem. Run the owned payload in its owner-controlled workspace.

Dependency installation alone does not switch the active runtime selector, launch a lifecycle, transfer unfinished tasks, grant write authority, replace project policy, or establish user Runtime acceptance. When a selector is present, the public run entrypoint verifies that it selects this installed bundle and has a complete cutover journal and cutoff witness before admitting new work. The orchestrating agent session invokes built-in collaboration tools and observes their results; the CLI does not invoke those tools or authenticate a caller-supplied report.

## Scoped files and lease continuity

Use repeated `--path` for files covered by selected products and repeated
`--repository-path` only for exact shared files outside all configured products.
For example, append `--repository-path docs.changelog.jsonl` to a project scope
command when that file is repository-shared. The snapshot is read-only and grants
no source-writing rights.

Before a lease operation, add `--inspect true` to the complete `vida-agent run`
command with the existing identity and selection. Pass the returned state version and
fence through the same public launcher. Add `--renew-lease true` only while the
same owner's lease is live. For expired accepted readonly work whose next wave
is unissued, use `--recover-expired-lease true --rebind-current-bundle true` under
the original verified authority. Keep the exact work and attempt; use the newly
returned ticket/current version for subsequent issue. Do not repeat historical
native actions or manufacture a no-effect report. Unknown outcomes, writer
assignments, binding drift and overlapping FIFO owners require their supported
reconciliation and deny these operations. Installed versions lacking these
modes cannot perform them.

The [system specification](system-specification.md#scoped-source-and-lease-continuity)
and [lifecycle](../instructions/development-lifecycle.md#execution-and-evidence)
own the contract. Local consistency evidence does not authenticate a native
call, grant physical isolation, or establish user Runtime acceptance.

## Session-driven workflow handoff

Use [pre-Host configuration](#configure-a-consumer-before-host-use) for an
eligible consumer. The v0.1.23 CLI rejects `runtime-config` as an artifact
repair kind. Changes to role profiles after Work exists require a supported
configuration owner operation. See the [current delivery state](next-actions.md#current-delivery-state).

The public run CLI coordinates a local advisory handoff. Call it first with the bound project, workflow, work, attempt, and scope arguments to prepare a new handoff or resume the same persisted one. The result includes the current `state_version` (`revision` and `digest`) and, while work is ready, the handoff and its next actions. A resumed request must keep the same selection and scope.

Before invoking any built-in collaboration tool for a ready wave, call the CLI with `--issue-wave true`, `--expected-revision REVISION`, and `--expected-digest DIGEST` from the latest result. This compare-and-swap persists the whole wave's issuance first and returns each action with its `issue_id`. The orchestrating session then calls the appropriate built-in spawn/send/wait/cancel tools and observes their actual results. The CLI does not perform those calls.

For each observed result, submit a bounded JSON file (1–32,768 bytes) at an absolute regular-file path using `--report /absolute/path/report.json` and the latest `--expected-revision` and `--expected-digest`. Each accepted report advances the state revision, so use the returned `state_version` for the next report. Include the matching action and issuance `issue_id`, handoff digest, work, attempt, scope, wave, action order, stage, role, result status, summary (up to 4,096 characters), `agent_id`, unique tool-call reference, summary digest, and evidence references required by the current report contract. When the wave is complete, the result exposes the next wave; repeat the issue, observe, and report sequence. Stop on a blocked or terminal result. If a process restarts with an issued action whose tool outcome is uncertain, resume for inspection and do not reissue that action automatically.

The report is advisory consistency input: local validation and CAS bind it to the persisted handoff, but caller JSON cannot authenticate a tool call or grant approval, review, delivery, or Runtime acceptance. Only session-observed results and separately required evidence can support lifecycle gates, and Runtime acceptance remains attributable to the user. If built-in session tools are unavailable, stop before side effects and record an execution GAP. This CLI has no external provider, Desktop/API, App Server, MCP, plugin, or host-service call path; configuration declarations for workflow, Cedar, or Edictum integrations do not mean this CLI enforces them.

An issued synthesis action supplies `synthesis_source_catalog`: its ordered
`result_refs` bind exact predecessor result IDs and digests, and citations use
the compact key `rN:<local source ID>` from that catalog. Local source IDs may
repeat across independent research results. The public `--report` path checks
the complete synthesis against those predecessors before its journal CAS; an
invalid citation is rejected without recording the report. The keys do not
relax external locator or independence-group checks.

For active synthesis records that predate this citation contract, use the
bundle-owned `bin/reconcile-artifacts.ts --kind synthesis-qualification` with
`--mode inspect`, then `plan`, then `apply` or `resume` and one exact
`--repair-id`. Planning requires the actor and timestamp; apply and resume
read the frozen plan. The command archives original record bytes and updates
only an exact, unambiguous active artifact set under maintenance and CAS. A
reported synthesis observation that could not normalize remains reported; use
`--kind synthesis-observation-correction` with its exact work, attempt,
action, issue, owner-thread and attributable correction pointer to plan a new
issue. That correction preserves the original observation and does not prove
no native effect. Inspect the frozen plan and current owner/selector state
before applying either repair. These commands do not grant Runtime acceptance.

The current source-write route uses cooperative exact-path ownership and scoped
source authorization, with source rereads at issue/report and validation/delivery
boundaries. External edits invalidate affected proof; a lease does not physically
prevent another local process from editing files. Local declarations establish
consistency, not human or tool-origin authentication. Installation and advisory
handoff do not close Runtime acceptance; the specification owns the precise
source/policy/evidence contract.

Public `vida-agent reconcile-artifacts --kind work-state --mode inspect
--project-root /absolute/consumer` reads existing canonical state without creating
a missing database, mutating pragmas or advancing lifecycle. The bounded
work-state repair supports `plan`, `apply`, `resume` and `restore` with
`--repair-id ID`; only plan requires `--actor STRING`. It normalizes its declared
optional transition field and freezes dependency bindings. It is not general
copied-bundle relocation or consumer migration proof. Qualified repair precedes
live current-v1 artifact changes or upgraded readers.

Consumer migration Source primitives retain canonical DB/WAL/SHM paths, save
historical row beforeimages under maintenance, and use synchronous filesystem
callbacks within the state transaction. The first admitted NEW work attempt
closes rollback even if preparation fails; initialization alone does not.
The Source-only async SDK helper `runConsumerMigrationState` in `trusted-host`
binds the repository root, operation ID, actor and baseline/restore mode; its
filesystem callback must be synchronous and idempotent. It receives configured
canonical/workflow database paths and initial consistent backup bytes (null on
retry). Unknown state blocks callback effects; interrupted restore retains its
fence and resumes the same operation. Use actual current helper and repository-only deployment-adapter qualification
before consumer effects; this guide supplies no migration CLI command. Candidate
and installed version/readiness come from public local-release state and current
operation evidence. Preserve
existing consumers and unrelated files until that route and the installed package
are qualified. SQL/filesystem atomicity and old-task migration are not promised.

## Same-operation native retarget

Use the packaged `vida-agent reconcile-artifacts --kind release-retarget
--mode inspect --project-root /absolute/source --operation ORIGINAL_OP` to inspect
the existing operation without effects. The Source caller first stages an already
formed candidate with `release-local --stage-native-retarget ORIGINAL_OP
--candidate RELATIVE_JSON`; the candidate contract binds schema
`VidaNativeRetargetCandidate/v1`, operation_id, version, source_binding, archive
and pack_metadata. It does not build or install.

`--mode plan --actor STRING` freezes attribution, candidate, original pointers
and custody. `--mode apply` or `--mode resume` uses that frozen plan with no new
actor argument. Preserve the original awaiting_assurance operation/version and
pending/successful pointer bytes or absence. An active worker, installation start,
changed or incomplete staging and unknown effects deny. Inspect the exact blocker;
do not allocate another operation, replace an orphan directory or repeat a build.
A clean planning reservation may continue its frozen plan before the first
custody directory exists. Exact preimages remain required. An existing partial
custody directory is preserved and denied; missing staged bytes are not recreated.

Retarget retains old SDK bytes and referenced failed/UNKNOWN evidence. Completion
does not qualify or install the candidate. A real trusted CI/CD receipt path,
current seal/reviews/reverse/CLEAR and attributable acceptance remain required;
the repository has a portable Source consumer but no activated CI profile/pipeline
or actual delivery receipt. An attributable trusted controller supplies the exact
request and actual observation; saved JSON cannot authenticate its origin. The
imported candidate comes from its sealed archive-owned asset, without a local
build verifier. GitHub is an optional repository adapter, not an authentication
prerequisite. Its ZIP reader and immutable workflow/job/check policy require
separate qualification; missing support does not authorize installation.
The specification owns the exact phase and recovery contract.

## Source native construction

In CI, `ci:pinned` runs the existing `build:pinned` then `prepack:pinned` once.
The direct standalone command is `node bin/bun.ts run build:standalone:pinned`
after that SDK build. It reuses only a still-current verified output
and refuses stale or conflicting output. It uses the existing frozen production
dependencies, physical copies, embedded resources and pinned Bun bytecode with
retained names. Source construction needs the declared development toolchain;
consumer execution uses the executable itself.

Local runtime resource checks use `node bin/bun.ts run test:resources:pinned`.
Build and installation checks belong to CI/CD. Missing current CI/CD receipts
remain delivery GAPs; local resource proof does not establish installed acceptance.

### Windows build timing

On 2026-12-03, the local Windows x64 standalone build of `7a47e7d3`
completed in 200.79 s on Bun 1.4.5. It reused the verified SDK output and
used private staging without NTFS compression. The executable passed native
identity verification. A separate cold `init` on that executable completed
in 66.02 s in an isolated consumer.

Record build time as a performance observation. Continue independent Runtime
work with current functional evidence and reuse verified artifacts while their
inputs match. Reopen build performance work for a reproducible error or
confirmed redundant reads. Follow the existing [test watchdogs](../TESTING.md)
and record download and verification, installer execution, and readiness
readback as separate durations.

## Quick Windows build and system-command reference

Build owner: `.github/workflows/agent-native-delivery.yml` and
`tooling/agent/native-ci-delivery.ts`. The workflow publishes the six build
files. CI/CD forms and publishes the exact package and metadata. No tests run at formation or installation.

The paired formation profile uses repository `pomazanbohdan/vida-stack-lite`
(ID `1340911900`), workflow `agent-native-delivery.yml` (ID `374583166`),
and the `native-linux-x64` and `native-windows-x64` jobs. Each job must have a
successful `native-build` step. Dispatch the Windows request as `request` and
the Linux request as `request_linux`, both for the same operation, version and
Source.

The repository owner sets `VIDA_NATIVE_CI_ENABLED` to the literal `false` and
sets `VIDA_NATIVE_CI_ADMISSION` to the returned `publication_admission` for the
exact publish dispatch. The admission binds the mode, Source commit and the
exact primary and Linux request JSON, including their request IDs. Build and
diagnostic authorization use the same fields with mode `build` or `diagnostic`.
A Windows-only build uses `-` in the Linux position. A Linux-only build puts the
same Linux request in both positions. Producers, Source assurance, diagnostics
and the publisher check admission before their effects. Preserve the selected
request bytes on retry.

Before replacing an issued predecessor, the release owner separately disables
old workflow dispatch, reconciles existing runs and publication objects, and
maintains the provider fence while changing the pending operation. GitHub
disabling stops new runs and leaves existing runs to settle. A rerun retains its
original commit and ref. [Disable a workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows) ·
[Rerun identity](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)

Inspect the prerequisites for retiring an issued native pair with
`bun run release:local -- --inspect-native-pair-retirement PENDING_OPERATION RULESET_ID`.
Use the active repository ruleset that restricts creation of the exact old
release tag and has an empty bypass list. Keep that restriction in force
through later publication. [GitHub ruleset creation restriction](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets#restrict-creations)

The read-only inspection checks the pending preparation and both requests,
verifies that the workflow is manually disabled and
`VIDA_NATIVE_CI_ADMISSION` is absent, and checks every visible run for terminal
status. The provider must expose drafts to the authenticated reader. The old and proposed tags
must be absent from both refs and releases. The result gives the next patch
version and retains the predecessor outcome as `UNKNOWN`.

With that protection held, prepare the next version using
`bun run release:local -- --prepare-retired-native-pair PENDING_OPERATION VERSIONED_COMMIT RULESET_ID`.
Use the reviewed commit whose manifest pins the next patch above the issued
version. The commit must descend from the Source bound to the retained
published tag. The command records the old pair digest and rule in the
preparation intent, then publishes the new local pending pointer under release
admission. Repeat the exact command after interruption to obtain fresh GitHub
evidence and resume the same preparation. Keep the old tag restriction in
force through successor publication. The prepared operation issues its own
two requests through the usual native delivery command.

For a PATCH successor to a verified publication, prepare the reviewed
pre-version commit descended from the published release commit with
`bun run release:local -- --prepare-after-publication OP BASE_COMMIT`.
The release owner retains the manifest afterimage as `manifest_after` (base64)
in the successor's `committed-source.json` beside its preparation receipt.
Apply those exact bytes to the isolated candidate before committing it.

If a correction lands before a committed preparation has issued requests or
started work, prepare the already-versioned descendant with
`bun run release:local -- --prepare-independent-successor PENDING_OPERATION VERSIONED_COMMIT`.
The new operation keeps the candidate version and leaves the earlier preparation
in custody. Use the returned operation with the same commit to issue the pair.

Produce the native requests with
`bun run release:local -- --issue-native-pair OPERATION COMMIT`.
Submit the returned `publication_inputs` JSON object as the workflow inputs.
Use `publication_admission` for the repository admission setting. Select the
published commit with `workflow_dispatch` on `main`. The input `source_commit`
must equal that run's
`GITHUB_SHA`. The command validates the repository identity and the commit's
package version, then records the selected commit, Source digest and both
request identities in the release operation. Exact retry uses the same commit
and request bytes. Push and dispatch have their own owners.
Linux publishes its five formation files; Windows retains its six.
The ordinary observation requires the selected run to complete successfully.

For formation ZIPs containing `candidate.json`, the local controller can stage
and observe both targets with
`bun run release:local -- --stage-observe-native-pair OPERATION SOURCE_COMMIT RUN_ID ATTEMPT LINUX_REQUEST_ID LINUX_ARTIFACT_ID LINUX_ZIP WINDOWS_REQUEST_ID WINDOWS_ARTIFACT_ID WINDOWS_ZIP ACTOR`.
The ZIP paths are repository-relative. The controller verifies both artifacts
through GitHub before staging, uses the existing retarget owner, then records the
paired formation. Retarget requires the same operation's prior SDK archive and
its recorded digest. For committed preparation the controller requires the
retained pair selection and reads Source from the selected commit. It rechecks
the selection and request bytes before staging and at retarget publication.
A partial stage or retarget is retained for inspection. This
does not publish a release or install an agent. Older ZIPs without candidate
metadata continue to use the manual staging and observation route below.

After staging the primary and peer candidates and retaining each formation ZIP,
the local controller can invoke `release:local` with
`--observe-native-pair OPERATION SOURCE_COMMIT RUN_ID ATTEMPT LINUX_REQUEST_ID LINUX_ARTIFACT_ID LINUX_ZIP WINDOWS_REQUEST_ID WINDOWS_ARTIFACT_ID WINDOWS_ZIP`.
ZIP paths are repository-relative. The controller uses the fixed profile above,
the selected committed workflow bytes, and the GitHub observer for each target.
`GITHUB_TOKEN` may supply API authentication. Successful observation records
local formation consistency; it does not publish a release or install an agent.

For a published paired release whose producer attempt failed overall, use
`bun run release:local -- --qualify-published-pair OPERATION RUN_ID PUBLICATION_ATTEMPT`.
The operation owns the sealed Source and request selection. The controller verifies
the successful publisher job, receipt and hosted release, then independently checks
both original producer jobs, Linux assurance and their exact artifacts. It retains
the verified evidence, rechecks the existing local test receipts against the sealed
Source, commits the existing paired Formation format and writes the qualification
marker last. Each producer archive has a 120-second download deadline.
A matching retry rechecks retained bytes. Conflicting or incomplete custody
remains fenced. Use `GITHUB_TOKEN` or `GH_TOKEN` for API access.
A paired Formation pointer without its qualification marker is not sufficient for
the qualified native install or runtime-code adoption. Installation and user Runtime
acceptance remain separate operations.

Before native installation, the operation journal retains an install basis. Ordinary
admission binds the owner-verified CI Formation and candidate archive; published
admission binds the qualification intent and expected paired Formation. Installation
and receipt recovery require the matching retained evidence. An operation without an
unambiguous basis remains UNKNOWN and requires owner reconciliation.
For published native installations, the selected qualified archive and its sealed
candidate payload supply the installed file inventory and bytes, including generated
native outputs. Recovery rejects missing, extra, linked or changed installed entries.
For an existing terminal local SDK pack, qualified intake requires the observed CI
SDK archive to match its retained bytes and terminal custody. Different local and
CI SDK archives are not joined by source identity alone and remain UNKNOWN.

The build and assurance jobs restore the Bun package cache before installing dependencies.
The key binds runner OS and architecture, the Bun pin, the package lockfile and
`bunfig.toml`. Changing only the release version keeps the key stable.
The Windows publisher restores only the exact producer key before its frozen
workspace install. It never saves workspace packages into the producer cache.
The release4 namespace isolates earlier cache entries while allowing
compatible later runs to reuse downloaded packages. The workflow checks any
restored key against the selected platform and Bun pin before installation.
Installation still uses `--frozen-lockfile --ignore-scripts --backend=copyfile`. Each run gets
fresh `node_modules`. Source, compiled outputs, receipts and credentials are not
cached. A cache miss downloads the locked dependencies normally. Cache hits do
not qualify a build. See the [Bun cache contract](https://bun.sh/docs/pm/global-cache)
and [GitHub cache action](https://github.com/actions/cache).

Save downloaded packages after dependency installation succeeds and before
compilation. A later compilation failure therefore retains the reusable cache.
Restore and save use the same key and directory. A miss requires a successful
save step and an exact cache API entry before native build formation. Cache
evidence alone does not establish runtime qualification or acceptance.

After a required build, inspect the cache action's restore/save result and the
repository cache entry. Record its exact key, ID, nonzero size and creation/access
time against that run. A successful workflow alone does not prove a populated
cache. An exact hit reuses the existing entry; it need not save another entry.
Confirm `cache-hit` on a later required warm build. Keep missing or empty cache
evidence explicit. Do not start a separate build solely to measure caching.

The historical Windows0.1.3 installation/cache observation is retained in
[its exact Source record](https://github.com/pomazanbohdan/vida-stack-lite/blob/a443545dce0495d0e7a90affebcb81d0c19b9ae7/packages/agent/docs/installation.md).
It is not the current Cloud runtime or evidence of a newly installed native.
Resolve the selected Bun from package metadata and current installed bytes/PATH
from the selected installation receipt and target observation. Source development
and an older native installation remain distinct states; Runtime acceptance is separate.
The installer imports its own in-box Utility module through $PSHOME, so a Node/Bun
caller does not depend on an inherited PSModulePath.

Keep the installer result separate from later observations. If installation
returns success and the selected bytes are installed, a failed observer needs
only a corrected observation. Do not reinstall because that observer failed.
Reuse `VidaNativeInstallationResult/v1` for the installer's actual version,
byte-integrity and cleanup result. Confirm effective PATH once. Do not repeat
native version/hash reads or project recovery inspection during installation.
Project readiness is a separate supported work operation.
When measuring delivery time, record artifact acquisition, installer execution
and project readiness separately. Use the existing qualified artifact and one
installer result for both the delivery record and timing review.
Change file namespaces separately from public command names and `--kind`
arguments. Keep those command identities as exact supported values.

For a public command's `--timestamp`, use UTC with three fractional digits:

```powershell
$timestamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'")
```

Pass that value to the command. The PowerShell round-trip `o` format has seven
fractional digits and does not match the current operation contract.

Run the maintained `packages/agent/tooling/install-windows.ps1`:

For installation from the public internet, download the released installer
outside the Source checkout, then invoke it without `-Source`:

```powershell
$installer = Join-Path $env:TEMP 'vida-agent-install-windows.ps1'
Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/pomazanbohdan/vida-stack-lite/releases/latest/download/install-windows.ps1' -OutFile $installer
& $installer -Action install
```

The release must already be public and contain both platform executables,
target-qualified manifests, platform checksum files and maintained installers.
This route needs PowerShell and Windows system facilities; it does not require
Git, Bun, Node, jq, a Source checkout or administrator elevation. Windows
development-test symlink rights are separate from consumer installation.

For an existing downloaded installer or an explicitly selected artifact:

```powershell
.\install-windows.ps1 install
.\install-windows.ps1 update
.\install-windows.ps1 -Action install -Source 'C:\Downloads\vida-agent.zip'
.\install-windows.ps1 -Action update -Source 'C:\Downloads\vida-agent.zip'
.\install-windows.ps1 -Action update -Source 'https://example.org/vida-agent.exe'
.\install-windows.ps1 -Action uninstall
```

When `-Source` is omitted, the installer selects the latest published release
once, then downloads the Windows executable, manifest and
`SHA256SUMS-windows-x64` for that exact tag. Those assets must exist in the
selected GitHub release. It verifies both checksums and the manifest version
before replacing the command. It parses the manifest from the same bounded
bytes used to check its SHA-256 before downloading the executable. It then
rechecks the file before replacement.
An explicit `-Source` continues to select the
specified file or direct URL; uninstall does not download a release.

Use an actual selected package address in place of the examples. URL downloads
require direct HTTPS without embedded login credentials, ambient authorization
or redirects. Explicitly selected signed query URLs are allowed. For a local EXE, an
adjacent manifest is used if present. ZIP input must contain the exact
`vida-agent-bun-windows-x64.exe` member. Use a standard single-disk release ZIP
with at most six flat files, names up to 128 bytes and no archive comments or ZIP64.
The installer uses only standard
PowerShell/.NET. It targets the current user and requires no elevation.

Installation adds the user PATH entry if absent. Update preserves an existing
entry. New terminals inherit User PATH; an existing terminal may need refresh.
Uninstall requires a matching installer receipt. The installer reads PATH
ownership and the prior receipt digest from the same bytes. Uninstall rechecks
it before modifying the installation and checks the moved receipt before
committing. It preserves project data,
configuration, lifecycle history and npm shims. No permanent previous binary is
created. Incomplete pending/previous files block retry until inspected. A known
legacy installed payload requires exact-owner cleanup after verified delivery.

For actual installed postproof, use the exact command from another directory:

```powershell
$nativeCommand = Join-Path $env:LOCALAPPDATA 'Programs\vida-agent\bin\vida-agent.exe'
& $nativeCommand version
& $nativeCommand instructions --path development-lifecycle
Get-Command vida-agent
```

Require actual native PATH precedence, version and the selected binary bytes.
These observations record installation; user Runtime acceptance remains separate. The Windows adapter does not rewrite release journals
or consumer configuration. Formation and installation follow the single development-lifecycle policy. The future automatic Release-only consumer contract is unchanged.
