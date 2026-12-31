# Agent verification

## Dynamic complexity gate

Pre-commit and `bun run quality:task` compare changed TypeScript files under
`packages/agent/src` and `packages/agent/bin` with their previous Git blobs.
Only the staged bytes count. The [architecture check](tooling/task-architecture.ts)
uses the [function inventory](tooling/function-inventory.ts) on both syntax trees.
Each function starts at 1. Conditions, loops, catch clauses, non-default cases and
logical operators add decisions. Nested functions get independent scores.

| Staged function | Maximum cyclomatic complexity (CC) |
| --- | --- |
| New, renamed or moved to a different file | 10 |
| Same unambiguous identity | Greater of 10 and previous CC |
| Anonymous callback or repeated scope | 10 unless identity and function text are unchanged |

A committed reduction from 14 to 12 makes 12 the next ceiling. Reducing one
function never pays for an increase above another's ceiling. When an ambiguous
callback needs edits, give it a clear responsibility and bring it within 10.
Do not split code solely to move branches elsewhere.

On failure, inspect the reported file, identity, line, previous score, staged
score and ceiling. Review `git diff --cached`, stage the correction and rerun.
Missing required blobs and parse errors block the check. The staged task JSON
reports `complexity` by file with functions checked, functions still above 10
(`aboveTarget`) and matched functions reduced from above 10 (`reduced`).
This local check does not measure coverage or replace frozen CRAP qualification.

## Development task

One development leaf owns one observable outcome and its smallest sufficient proof.
Reuse existing protection when it detects the defect. Independent review
confirms that the new proof catches the stated defect. Read-only work is separate.

| Ready when | Evidence |
| --- | --- |
| The AC describes an observable result | Affected boundary, failure and baseline |
| The proof covers the change | Staged implementation, affected callers and exact static or executable evidence |
| Each test adds a distinct signal | Independent expectation, reproducible inputs, equivalent protection for removed cases |
| The result is verified | Matching revision, applicable executions, cost delta and independent verdict |

No test quota. Cosmetic edits, empty selections, omitted cases and stale evidence
cannot close a task. Missing proof stays open. FAIL and UNKNOWN retain their owners.
Delivery and attributable user acceptance are separate.

## Choosing a test

A test earns its place by a defect only it catches. Counts and coverage percentages
show neither. Take the first step that suffices:

1. Name the defect. Without one, add no test.
2. Keep the existing check when it already fails on that defect.
3. Make the defect impossible: a type, a storage constraint or a simpler structure.
4. Reject it at ingress or by a static rule.
5. State a law: one property or model instead of a list of examples.
6. Add a row to an existing table.
7. Cross a real boundary only for a defect that lives there.
8. Add one end-to-end path for a critical user route, without repeating lower branches.

A new permanent test fails on the previous version or on an injected defect and
passes on the fix. Record expectations from the requirement before writing tests,
never from current output. Probes and diagnostic tests stay uncommitted. Weakening
an assertion, deleting a case or updating a snapshot needs a requirement change.

Do not add a test that repeats the compiler, schema or library, mirrors the
implementation or its own stub, pins text or constants without a contract, waits
on a real clock or asserts nothing. Access, privacy, data integrity, migrations,
concurrency, recovery, money, irreversible effects and real-defect regressions are
never removed on coverage, name or a model's opinion alone.

Reduce cost in this order: slow construction, then selection, then duplicates.
Profile first. A deletion that saves seconds is not worth its review.

## New and modified files

The [function inventory](tooling/function-inventory.ts) covers every maintained function,
method and closure in changed production files. Generated code, dependencies and tools
have explicit classifications. Affected callers and pre-existing gaps stay visible.
Each applicable scenario has an exact case and outcome. Exclusions need contract evidence.
Unchanged unrelated debt stays outside the task.

- Internal states are exhaustive. External values are validated at ingress.
- Pure decisions have independent expectations and no ambient effects, including indirect I/O.
- Zero, one, many, boundary, interface, exception and simple cases are accounted for.
- Stateful behavior includes fresh, explicit, persisted and replay modes where applicable.
- Real boundaries retain denial before effect, restart, persistence, CAS and UNKNOWN.
- Valid inputs come from the configured project and allowlist. Negative controls
  distinguish unregistered projects from other registered projects and prove fixture corruption.
  Shared fixtures preserve configured-root and portable-template behavior.
- Developers own their test corrections. Vida-Test owns shared patterns and audits.
  TeamLead receives reproducible out-of-scope defects and tool versions.

[Boundary-specific cases](docs/verification/boundaries.md) apply only to affected contracts.

## Suite budgets

A test file is limited to 500 lines, 32 KiB, 100 lines per case and 20
registrations. New files must fit. Changing a file already over a limit must
shrink it: no exceeded measure grows and at least one decreases. Platform skips that the suite already declares
do not block a task; adding a disabled case still does.

## Package dependencies

The SDK builder and pre-commit snapshot use `packages/agent/node_modules`.
For a clean Windows build, follow the [producer workflow](../../.github/workflows/agent-native-delivery.yml).
Copy the package into an isolated directory with no parent workspace manifest.
From the package directory run `bun install --frozen-lockfile --ignore-scripts --linker=hoisted --backend=copyfile`
with the pinned Bun. Restore the rest of the workspace in the copy after installation.
Keep both lockfiles unchanged. SDK declarations require the package's
`node_modules/typescript/bin/tsc`. A workspace-only install or a compiler on
`PATH` cannot supply that input.

## Full test run

From `packages/agent`, use `bun run test` or `bun run test:targeted ./tests/...`.

`bun run test:targeted tests/automatic-work-correction.test.ts` uses up to
three workers for this single file. Each case must pass exactly once across
the shard reports. Failed runs print the directory containing the reports.
Set `VIDA_TEST_JOBS=1` for a single process and live output. Filters, Bun
options, multi-file selections and evidence collection keep their existing
execution paths.

For a slow suite, run `bun run test:parallel ./tests/run-entrypoint-recovery.test.ts`.
Supply one or more distinct files from the full gate. Filters, flags, excluded
files and partial canary pairs are rejected. The runner uses the full gate's
shards, isolation rules, SDK checks and worker limits. Set `VIDA_TEST_JOBS` to
limit parallelism. It prints the executed case count and a unique temporary
directory containing JUnit reports and logs. Zero executed cases fail the run.
This focused result covers only the selected files. Use `bun run test` for
the full gate.

The parent gate verifies SDK inputs before launching workers and reuses a current
`dist`. Missing, incomplete or stale SDK outputs are rebuilt under the SDK lock.
Explicit test paths skip preparation when no selected suite uses the SDK.
Broad filters prepare the SDK conservatively. Raw `bun test` bypasses the gate.
Check that the intended cases actually ran.

To reproduce the interference check, run `bun run test:targeted tests/runtime-config-rebind.test.ts tests/runtime-config-rebind-delivery.test.ts`.
When a literal file list includes both suites, the runner executes rebind before
delivery in one process and isolates the remaining groups. In a mixed literal
list with only one member of the pair, that suite runs in a dedicated process.
The runner never adds an unrequested partner. Filters and explicit
Bun options retain Bun's selection and ordering behavior.

`test` runs the current typecheck and then the [runner](tooling/gate-parallel.ts).
It discovers every test file under `tests` and the repository's `tests/agent`, so
a new file needs no registration. Only an `excluded` entry with its reason in the
scheduling data keeps a file out. The four gate scripts (`test:pinned`,
`test:repair:pinned`, `test:host-state:pinned`, `test:run-entrypoint:pinned`)
remain named subsets that run alone. Each unsharded file gets its own `bun test`
process except for the ordered interference canary pair, which shares one.
Each name shard runs in a separate process. A successful worker must report
JUnit counters and at least one registered case for every scheduled file.
Platform skips count as registrations only. The ordered pair must report both
files in execution order.

The runner gives each single-file unit in `isolatedConsumers` a private copy
of the four repository context files so concurrent readers use separate config
locks. It removes the copy when the child settles. Add a suite only after
verifying that it needs no other repository files. An explicit
`AGENT_RUNTIME_TEST_CONTEXT_ROOT` or `AGENT_RUNTIME_TEST_REPOSITORY_ROOT`,
or a multi-file unit keeps the original context. A checkout with `.vida`
also keeps it unless the only entry is the regular reader control file
`storage-admission.v1.sqlite`. The runner never copies that database.

[Scheduling data](tooling/gate-shards.json) holds duration estimates, name shards
of the longest files and concurrency limits. Files in `exclusive` run alone
first unless explicitly qualified in its `windowsPaired` subset. On Windows
with at least two jobs, that subset then runs in separate
processes with at most two active at once. This phase finishes before the
general pool starts. Other platforms and single-job runs keep those files
in the serial phase. Keep files with load-sensitive deadlines exclusive
unless paired runs preserve the same cases and assertions with sufficient
time remaining before every deadline.
A name shard repeats the file's hooks. The last
shard selects every unlisted case. JUnit must show exactly one execution per
registered case across the shards. Keep suites with platform skips unsharded
in full and focused gates.

Cases without an explicit deadline get 30 seconds, up from 5 in the serial phase
scripts. Explicit case and hook deadlines are unchanged. The pool uses at most 8
processes by default. A positive integer in `VIDA_TEST_JOBS` overrides that
default. Copy needed evidence from `.tmp/gate-parallel` before the next run
replaces it.
Run on mains power: battery throttling and sleep expire case deadlines.
This run is a functional check, not coverage or mutation admission.

### Local WorkItem store and recovery feedback in WSL

The parallel runner splits each suite across four processes when workers
are available. Each process owns its fixture state. The last group also
runs new cases. Set `VIDA_TEST_JOBS` to cap simultaneous workers.

For repeated checks in a Linux checkout, use a private tmpfs directory for
fixtures when memory permits. From `packages/agent`, check available RAM with
`free -h` and verify the filesystem and free space with `df -hT /dev/shm`.
Run this in Bash with the pinned Bun version.

```bash
(
  test "$(stat -f -c %T /dev/shm)" = tmpfs || exit 1
  test "$(bun --version)" = "$(cat .bun-version)" || exit 1
  d=$(mktemp -d /dev/shm/vida-work.XXXXXXXX) || exit 1
  printf 'Fixture directory %s\n' "$d"
  TMPDIR="$d" TEMP="$d" TMP="$d" bun run test:parallel \
    tests/local-work-item-store.test.ts tests/local-work-item-recovery.test.ts
)
```

Check that the logged fixture roots are under the printed directory and that
all declared cases ran. Both suites retain roots even on success. Preserve
required evidence on persistent storage before WSL shuts down. Release only
the owned directory after reconciling retained fixtures. Keep disk-backed
checks for persistence and all required platform gates.

## Completion commands

The [manifest](package.json) owns available commands and [Bun pin](.bun-version) owns runtime identity.
[Pre-commit](tooling/knip-precommit.ts) checks staged code and test budgets.
Root's `quality:task` runs the [selected proof](tooling/task-proof.ts) and gate controls
on the same snapshot. Each control suite runs once. A missing or skipped control
blocks completion. Controls cannot fill gaps in the task's own evidence.
When the proof selects any suite besides the controls, the gate first builds the
package inside the snapshot from staged bytes. It never reads the worktree's
`dist`, and a failed build blocks completion.

For a complete staged suite, JUnit must include each required literal test
title with its registered multiplicity. Extra parameterized rows cannot
replace missing titles. Recognized platform and environment guards select
the active branch. Unresolved conditions still require evidence. Focused
runs check the selected cases separately.

Complete staged runs of `stopped-source-capture` use up to six workers.
Keep the four cases that prepare a contained controller in the first two
groups. With one to three workers, the scheduler combines groups round-robin.
With four or five workers, the remaining groups run as slots become free.
Complete staged runs of `automatic-work-correction`,
`bun/historical-corrective-rebind`, `bun/persistent-session-handoff` and `run-entrypoint-mutation` use
the full gate's name groups and complement with at most three workers.
Complete staged runs of `release-retarget-state` and `run-entrypoint-recovery` use up to four workers.
Retarget uses three measured name groups and a fourth group for every unlisted case.
With three workers, retarget distributes the third group's cases across the other
two groups and the complement. Keep that group ordered by measured duration, longest first.
Each recovery shard uses one process and one copied package. With fewer
than four workers, routes in the same shard run sequentially. The staged
report reader uses the same worker count as the scheduler.
CLI calls within a route stay sequential so each restart reads the previous process's state.
Complete staged runs of `runtime-config-rebind` use up to four processes.
The scheduler groups title prefixes by measured duration for the available
worker count. The last worker runs every remaining case. Full gates still
run rebind and delivery together in order.
On Linux a complete staged `bun/host-state-expired-issued-source-report-recovery.test.ts`
run uses up to three processes. Each process owns its fixtures and clock.
The last group includes unlisted cases. Full gates keep this file intact.
On failure the queue stops dispatching and waits for active workers.
Each worker inherits the staged environment
and the original test deadlines. The parent checks identical JUnit inventories
and exactly one execution per case before counting passes across workers.
Set `VIDA_TEST_JOBS=1` to run serially. Focused, generated and mutation runs
stay serial, as do suites with detected conditional registrations or
conditional matrices, with one staged exception. On Linux a complete
`bun/host-state.test.ts` run can use up to four processes because its direct
`test.skipIf(process.platform === 'win32')` case runs on Linux. Other
conditional guards and matrices still force serial execution. The staged
workers must all report the same inventory and execute every case exactly
once between them. Windows, coverage and mutation keep Host serial.
Setting `VIDA_RETAINED_PAIR_FIXTURE` keeps the staged
retarget suite serial to isolate retained publication evidence.

Strict compilation suffices for erased declarations with no runtime change.
Runtime modules need linked, passing suites without new skips. [Selection](tooling/task-architecture.ts)
can reuse existing properties, models or schema rejection checks. Indirect I/O
in pure code and unvalidated external input remain review blockers.

An unchanged suite can supply runtime proof through `VIDA_TASK_REUSE`.
Use a JSON array of records with `source` and `test` as repository-relative paths,
`case` as the exact Bun JUnit case name, and `criterion` as the acceptance condition.
The gate runs the entire named suite from the index. Each named case passes exactly
once, and the report records the declaration, suite digest and staged delta digest. With explicit
reuse, `quality:task` and pre-commit use the same executable proof. Keep the
declaration in the command environment through commit. Independent review binds
each named case to the changed behavior and its regression risk.

When review can finish after local commit, run the proof once. With the repository
hooks installed, set `VIDA_TASK_PROOF_FILE` for that commit only. Choose a new
absolute path outside the checkout. This requests the same staged checks and
selected suites as `quality:task`, including when an existing suite changed and
no reuse declaration is needed. Keep any required `VIDA_TASK_REUSE` declarations.

```sh
proof_dir=$(mktemp -d) || exit 1
VIDA_TASK_PROOF_FILE="$proof_dir/task.json" git commit -m "Describe the implementation"
```

Check that the commit succeeded and the report has `scope` equal to `staged-task`.
Bind review to its `deltaSha256` and the committed tree before push. Explicit
`VIDA_TASK_REUSE` alone still prints the report in the hook output. If proof is
missing, stop publication and verify the exact delta. Run `quality:task` separately
when proof is required before commit or the hook does not run the selected suite.

For a slow clean-init change, assign the recovery suite to the staged proof
when it covers the change. Run the other independent suites with
`bun run test:parallel` and exact file paths. Check the staged report for the
recovery file and named case before counting the combined coverage. Keep a
separate run for any required shared-process or platform check.

A new test registration states the defect it catches. Add
`{ "test": "<suite path>", "defect": "<failure the existing checks miss>" }` to the
same `VIDA_TASK_REUSE` array, once per suite that gains registrations. A registration
that replaces a removed one needs no defect. A suite split into more cases than it
removed needs one. The report lists the declarations for review.

Removing a test registration requires an equivalent surviving case or a retirement
declaration. In the same
`VIDA_TASK_REUSE` array, use `test`, `case`, `criterion` and
`replaces: { "test": "<old path>", "line": 1, "column": 1 }` in place of `source`.
The gate lists unmapped registrations with their original Git coordinates.
The survivor can be unchanged or staged. The report binds both versions.
Review compares the original failure mode with the surviving assertion and
checks changes to generated or imported inputs beyond the staged registration inventory.

Retire a registration only when the behaviour it checked no longer exists:
`{ "test": "<old path>", "retired": { "line": 1, "column": 1 }, "reason": "<what was removed, and where>" }`.
A deleted suite without registrations (a top-level assertion script) uses
`"retired": "script"`. Each declaration matches exactly one staged removal; unmatched,
incomplete or extra fields are refused, and undeclared removals still block. The
report records the reason with the removed blob for review to check.
Suites register through `bun:test` or `node:test`.
For review, set `VIDA_TASK_PROOF_FILE` to a new absolute path when running
`quality:task`. Attach the resulting JSON and bind the verdict to its staged delta digest.

New and touched suites fit the [size limits](tooling/task-proof.ts). `quality:test-size` lists the migration backlog. Each file
owns a behavior or role and runs independently via `test:targeted`. Shared
fixtures have no test registrations. Generated checks use [assertProperty](tests/helpers/assert-property.ts) for execution and replay evidence. Measure bytes, cases and elapsed time separately.
The report records `elapsedMs` per suite. It is an observation, not a budget.
Only an authorized `quality:task:mutation` runs matching pilots. Unmapped changes
need independent equivalent detection evidence. A new delta invalidates the report.

### Test minimization

[Research](docs/research/testing/minimal-tests.md) informs the independent verdict.

| Boundary | Evidence required for closure |
| --- | --- |
| New registration | The stated defect is real and no existing case catches it. The gate checks only that it is stated. |
| Test selection | Observable defect and relevant caller for every changed behavior. Import reachability alone cannot establish this. |
| Repeated examples | Distinct failure modes or one typed table. A property or model has an independent oracle, reproducible seed and retained regressions. |
| Types and effects | Invalid internal states are unrepresentable. External data still has rejection cases. Real adapters retain failure, recovery and state checks. |
| Reduction | Removed cases map to surviving checks. Critical changes need authorized targeted mutation evidence or demonstrated equivalent detection. Unmapped risk stays open. |
| Cost and release | Same inputs and environment for cost comparisons. AI changes retain independent evals, production signals and rollback when applicable. |

## Lint and type contracts

Maintained code and tests are native TypeScript. Generated output is confined to
declared boundaries. The [staged gate](tooling/knip-precommit.ts) and
[Oxlint configuration](oxlint.config.json) own enforcement. No warnings, new
suppressions, weaker rules, reduced selections or altered baselines to conceal failures.
The original failure and cleanup failures remain observable. No staged gate
may change the index or hide unstaged differences. The hook does not
authorize coverage, CRAP or mutation at push.

## Evidence and quality gates

Completion requires independent coverage and mutation evidence where authorized
and applicable. The frozen per-function and risk budgets for complexity and CRAP,
non-regression baseline, applicable scenario matrix and exact input bindings remain
mandatory. Focused results cannot establish whole-product qualification.
`quality:task` proves only the staged scope. A campaign may skip a contour
only with matching retained evidence. Frozen CRAP requires the registered Git
budget and matching measurements. Full qualification requires the complete
budget at HEAD and a report reproducible from validated coverage.
No mutation without authority. [Qualification contracts](docs/verification/qualification.md)
and [contour contracts](docs/verification/contours.md) govern their respective scopes.

## Local execution policy

[Execution constraints](docs/verification/execution.md) bind affected tools, inputs
and suites. Native observations and synthetic fixtures remain distinct.
Build and installation do not run test suites.

`quality:task` and pre-commit share the [artifact gate](tooling/clean.ts).
Clear local builds, package inspection output, and obsolete Bun caches before
committing. Agent build cleanup uses `bun run clean:dist`. Keep generated
artifacts outside the Git index. Retain rollback state and failed or uncertain evidence.
Scratch limits count file bytes: 256 MiB written within seven days per entry,
512 MiB written within seven days in total, and 4 GiB of all scratch files.
When an aggregate limit is exceeded, the check reports the excess in bytes
and the largest entry for that period. Confirm with the owner that the run
has finished before archiving its evidence.

## Process, timeout and fixture safety

[Isolation contracts](docs/verification/isolation.md) govern native resources,
timeouts and parallelism. An uncertain effect remains fenced until reconciled.
A timeout under load alone cannot establish a regression.

## Fast lane for delegated worktrees

A bounded assignment identifies the revision, files, AC, test improvement,
baseline, limits and evidence. The [worktree owner](tooling/setup-delegate-worktree.ts)
controls dependency reuse. Linked inputs require identical locks and shared build
output requires identical HEAD. Source walks require physical copies where links
are rejected. Delegate evidence includes focused tests and a clean lint delta
on touched files before broad checks. Root owns broad validation,
baseline reconciliation, integration and commits.
Two identical inconclusive probes end that approach. Further work requires
a new hypothesis and a distinguishing check, or a recorded blocker.

Local admission depends on recorded free physical RAM. Below 4 GiB no lane
or heavy checks, 4 to under 8 GiB one writer and serial checks only.
The anti-slop campaign runs one implementation pilot at a time.
Independent read-only reviews may run in parallel. One heavy foreground
operation at a time. A memory stop requires a fresh measurement.

## Specialist references

### Evidence status

[Applicable contract](docs/verification/execution.md#evidence-status)

### Native Windows push without symlink fixtures

[Applicable contract](docs/verification/execution.md#native-windows-push-without-symlink-fixtures)

### Commands and pins

[Applicable contract](docs/verification/execution.md#commands-and-pins)

### Main-runtime-core focused shard resource review

[Applicable contract](docs/verification/qualification.md#main-runtime-core-focused-shard-resource-review)

### Bun-host-state focused shard resource review

[Applicable contract](docs/verification/qualification.md#bun-host-state-focused-shard-resource-review)

### Gitless contour execution

[Applicable contract](docs/verification/contours.md#gitless-contour-execution)

### Trusted coverage and native isolation

[Applicable contract](docs/verification/contours.md#trusted-coverage-and-native-isolation)

### Rolling contour repair cycle

[Applicable contract](docs/verification/contours.md#rolling-contour-repair-cycle)

### Automatic contour progress document

[Applicable contract](docs/verification/contours.md#automatic-contour-progress-document)

### Focused controller CLI counter custody

[Applicable contract](docs/verification/contours.md#focused-controller-cli-counter-custody)

### Parallel testing: current status and required contract

[Applicable contract](docs/verification/isolation.md#parallel-testing-current-status-and-required-contract)

### Required agent regressions

[Applicable contract](docs/verification/boundaries.md#required-agent-regressions)

### Formation and installed evidence

[Applicable contract](docs/verification/boundaries.md#formation-and-installed-evidence)

### Development-controller qualification

[Applicable contract](docs/verification/boundaries.md#development-controller-qualification)

### Integration, assurance and acceptance

[Applicable contract](docs/verification/boundaries.md#integration-assurance-and-acceptance)

### LocalWorkItem native integration cases

[Applicable contract](docs/verification/boundaries.md#localworkitem-native-integration-cases)
