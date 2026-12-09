---
name: bun-test
description: Write, review, run or diagnose Bun TypeScript tests for the VIDA Agent package (packages/agent), including focused selection, fixture isolation, timeouts and authorized coverage work.
---

# Bun Test development

Resolve the repository root from `AGENTS.md` and `AGENT.sidecar.md`. Use this
skill for `packages/agent`. For other packages, use their own test commands and
policy from the project map.

Read the [Agent testing guide](../../../packages/agent/TESTING.md) and the
affected package scripts. The guide owns commands, timeouts and evidence gates.
For an affected product scenario, also open its section in the
[regression contracts](../../../packages/agent/docs/research/test-regression-contracts.md).
Consult the [self-development protocol](../../../packages/agent/instructions/development-lifecycle.md#self-development-protocol)
when the task crosses a governed lifecycle boundary.

## Run a focused check

From `packages/agent`, use the launcher and the exact case name:

```sh
bun bin/bun.ts test ./tests/FILE.test.ts --test-name-pattern "^CASE_PATTERN$"
```

Check the executable against the package's `.bun-version`. Use the package
working directory and explicit `./tests/...` paths so the run selects the
declared configuration, preloads, seed and files. Check a conditional case's
declaration profile before selecting it. Use the existing profile without starting
an unrelated coverage producer. Escape regex metacharacters in literal
names and confirm actual file and case counts. Check the exit status and
assertions. Zero-match and skip-only results leave the requested case unverified.
A filtered run proves only the cases it executes. Run the separately required
typecheck through its existing owner. A newer Bun version needs qualification.
Keep runtime and declaration versions in their declared owners and test suites
out of build and install. A profile change alone does not prove a speedup.

## Choose a reference by task

| Task | Open |
| --- | --- |
| Design a regression or choose an oracle, including SQLite cases | [Regression design](references/regression-design.md) |
| Exercise a specific Source, Work, Host, Journal or delivery transition | [Runtime scenarios](references/runtime-regressions.md), then use the affected canonical regression contract |
| Diagnose fixture leaks, mock pollution, child process output or scoped checks | [Fixtures and subprocesses](references/fixtures-and-subprocesses.md) |
| Investigate overruns, missing profiles, lock contention or parallel runs | [Performance diagnostics](references/performance-diagnostics.md) |
| Prepare SDK-dependent inputs, investigate counters, or run authorized mutation or coverage checks | [Coverage, mutation and SDK checks](references/coverage-and-sdk.md) |
| Work on an explicitly active rolling contour | [Rolling contour procedure](references/coverage-and-sdk.md#active-rolling-contour) |

Keep behavior, timing and numeric qualification separate. The final-check owner
collects qualified coverage, CRAP and mutation outputs. Scope hooks to their
fixtures, await owned work, restore mocks and resources, and retain roots with
unresolved effects under the package's recovery rules.

Keep testing policy in TESTING.md, scenario contracts in the regression reference
and dated measurements in work evidence. Verify local links and commands after
changing the skill.
