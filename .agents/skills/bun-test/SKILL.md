---
name: bun-test
description: Use for writing, reviewing, running or speeding up Bun tests in VIDA Agent. Covers targeted checks, full runs, Windows timeouts, test isolation, missing build output, fixture cleanup and coverage evidence.
---

# Bun tests in VIDA Agent

Start with the failing behavior and the smallest check that can distinguish it.
Read the repository sidecar, [testing policy](../../../packages/agent/TESTING.md)
and [package scripts](../../../packages/agent/package.json). For other packages
use their own scripts and pins. Open only the relevant references below.

## Run the right check

Work from `packages/agent`. Use the pinned launcher through the package scripts.
Verify the selected version against [the pin](../../../packages/agent/.bun-version).
Keep the package working directory, seed, environment and declaration profile.
On Windows use a task-owned directory under `D:\temp` for TEMP, TMP and TMPDIR.
Check [resource limits](../../../packages/agent/TESTING.md#fast-lane-for-delegated-worktrees)
before heavy work.

1. `test:targeted` skips SDK preparation. After `clean:dist` or relevant input
   changes, run `bun run build` once before suites using built exports or a
   contained controller. These include `execution-catalog-contract` and callers
   of `createFailedFinalCorrectionFixture`. For focused coverage, keep dependent
   suites in `sdkArtifactTestPaths` in `tooling/bun-coverage-evidence.ts`.
2. Use an explicit relative path and an anchored, regex-escaped test name.
   Bare filters at repository root can also select retained coverage copies.
   Replace this example with the case under investigation.

   ```powershell
   bun run test:targeted --test-name-pattern '^every test file on disk is scheduled unless it is excluded with a reason$' ./tests/gate-parallel.test.ts
   ```

3. Check the exit code, executed names, assertions, skips and cleanup. A filter
   matching zero runnable cases gives no proof. Check enclosing suites and
   conditional registration before retrying. Run the whole affected file
   with `bun run test:targeted ./tests/gate-parallel.test.ts` to catch shared state.
4. For the [full functional gate](../../../packages/agent/TESTING.md#full-test-run),
   build first and run `bun run test` once on the integrated revision. The runner
   discovers files, runs exclusive units first and preserves the ordered canary
   pair. Name shards repeat setup. Preserve the final complement and verify
   JUnit inventories. Save needed logs before the next run replaces
   `.tmp/gate-parallel`. Named phase scripts cover subsets.

## Shorten feedback without losing evidence

- Run routine tests on the faster measured platform (Windows or WSL).
  Use the other only for platform-specific checks or required verification.
- Assign independent questions with a base revision, exact paths, failure,
  expected result and proof. Workers return focused checks and lint deltas.
  Root reconciles intervening changes and owns broad checks. Run one heavy
  operation at a time. Reuse evidence only while its bound inputs match.
- Compare identical cases, assertions, pin, build, concurrency and machine load.
  Record wall time separately from summed worker time. Separate startup, hooks,
  case body and cleanup. A narrower selection measures feedback latency only.
- Check explicit hook and case deadlines before changing a timeout. Compare
  isolated and loaded runs. To diagnose pool contention, temporarily set
  `VIDA_TEST_JOBS=1` for the full runner and restore the previous value.
  Retain the original failure. Two identical inconclusive probes require a
  different diagnostic.
- Await async work, scope hooks and restore spies, clocks and environment.
  Clearing calls preserves implementations. Restoring spies leaves module
  replacements in place. Isolate persistent module changes in a fresh process.
  A timeout or direct child exit alone cannot settle unknown effects.
  Retain failed or uncertain fixtures and receipts until reconciled.

## Choose evidence

Follow [test selection](../../../packages/agent/TESTING.md#choosing-a-test)
and the [regression contracts](../../../packages/agent/docs/research/test-regression-contracts.md).
Use an independent expectation and show the defect before the fix.
For new, reused, replaced or retired cases follow the
[staged proof rules](../../../packages/agent/TESTING.md#completion-commands)
for `VIDA_TASK_REUSE`. Keep typechecking, functional results, coverage,
mutation and installed Runtime acceptance separate. Only the designated
evidence owner runs authorized numerical qualification.

| Question | Open on demand |
| --- | --- |
| What assertion detects the defect? | [Regression design](references/regression-design.md) |
| Which existing fixture exercises the real transition? | [Runtime scenarios](references/runtime-regressions.md) |
| Who owns cleanup, SQLite connections or child processes? | [Fixture lifetime](references/fixtures-and-subprocesses.md) |
| Where did the time go? | [Performance diagnostics](references/performance-diagnostics.md) |
| What proves coverage or mutation results? | [Coverage and SDK](references/coverage-and-sdk.md) |

## Bun behavior

Check upstream [selection](https://bun.com/docs/test),
[timeouts](https://bun.com/docs/test/runtime-behavior),
[hook scope](https://bun.com/docs/test/lifecycle),
[mock restoration](https://bun.com/docs/test/mocks) and
[coverage limits](https://bun.com/docs/test/code-coverage) against the pinned
version. A successful LCOV export alone cannot establish threshold enforcement.
Keep project rules in the testing policy and measurements in work evidence.
