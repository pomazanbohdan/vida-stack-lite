# A2b.1 Source Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close A2b.1 Source evidence: on a clean revision, the full Source verification passes, including PLAN and EXECUTE transitions, denials, and state preservation for the known-writer-failure correction route.

**Architecture:** Verification-only task. The B4 implementation (owner-agreed 2026-12-12) already landed in commit `683a5a6ce5bbfab1b9bfe71eb1357aec9e1c0825`; its own commit body records "Full Source assurance remains pending". This plan executes the A2b-touched suites on current clean HEAD, cites the already-green full host-state selection at the same revision, and records the evidence in the work record plus `next-actions.md`. No Source code changes unless a failure is localized inside A2b scope.

**Tech Stack:** Bun 1.4.5 (package pin via `bun bin/bun.ts`), TypeScript, `packages/agent` test suites via `bun test --timeout 5000`.

**Spec:** `packages/agent/docs/next-actions.md` Active task list, Agent queue (A2b.1 row; first-result paragraph lines 26-29); `.agent/work/agent-flow-reactualize/S1-order.md` A2б entry (lines 197-199); `.agent/work/agent-flow-reactualize/WORK.md` B4 decision (2026-12-12); `packages/agent/docs/system-specification.md` writer-correction sections (approx lines 3239-3300); `packages/agent/TESTING.md` development-task contract.

## Global Constraints

- Evidence binds one clean revision: HEAD `95d34a20c` (or its descendant if only docs/evidence commits land). Record the exact revision in every evidence artifact.
- A2b semantics under test: one correction in the current phase (`PLAN→PLAN` or `EXECUTE→EXECUTE`) only after confirmed writer-failure consequences and fresh write permission; same-configuration only; denial before any successor commit preserves state; unknown outcomes are never replayed.
- Between Checkpoint A and B2 the Source is frozen: this task changes no `src/` code unless a reproduced failure is localized inside A2b scope, in which case the fix is the minimal causal change with its own targeted re-run.
- The pre-existing `test.skipIf` registration in `tests/bun/host-state.test.ts` must remain byte-identical (disabled-test fingerprint gate).
- Test counts, names, timeouts, and `expect(` count (2638 in `host-state.test.ts`) do not change in this task.

## Review Focus

1. Windows stopped-source preparation reaching its 60 s `beforeAll` limit (known from the implementation commit and next-actions Windows item) — a timeout here is evidence to localize, not to retry blindly.
2. Phase confusion: a correction authorized under one phase or configuration executing under another must deny before any successor commit.
3. Denial side effects: every denial path must leave Work/Ledger/Journal bytes unchanged.
4. Unknown writer outcomes must fence replay: correction must never re-issue an uncertain effect.
5. Fresh-permission reuse: one authorization permits one bounded corrective execution; a further FAIL stops until another explicit authorization.

---

### Task 1: Confirm B4 implementation identity on current HEAD

**Files:**
- Read: `packages/agent/docs/next-actions.md:24-47`, `.agent/work/agent-flow-reactualize/S1-order.md:197-199`

**Interfaces:**
- Consumes: HEAD `95d34a20c`.
- Produces: confirmed ancestor relation for `683a5a6ce` and its file list (A2b-touched suites for Task 2).

- [ ] **Step 1: Verify ancestry and touched suites**

Run: `git merge-base --is-ancestor 683a5a6ce HEAD; git show --stat --oneline 683a5a6ce`
Expected: exit 0 (ancestor); touched suites include `tests/stopped-source-capture.test.ts`, `tests/bun/lifecycle-state.test.ts`, `tests/runtime-config-rebind.test.ts`, `tests/bun/host-state.test.ts`.

### Task 2: Run A2b Source suites on the clean revision

**Files:**
- Test: `packages/agent/tests/stopped-source-capture.test.ts`, `packages/agent/tests/bun/lifecycle-state.test.ts`, `packages/agent/tests/runtime-config-rebind.test.ts`
- Evidence (existing, same HEAD): `.agent/work/host-state-test-rewrite-20261222/pilot-baseline.log` (full 9-file selection incl. `host-state.test.ts`: 382 pass + 1 skip / 0 fail / 6795 expects, 438.94 s at `95d34a20c`)

**Interfaces:**
- Consumes: built `dist/` (suites drive the public `run()` harness).
- Produces: pass/fail counts and timings per suite, recorded in Task 4.

- [ ] **Step 1: Build the package**

Run (from `packages/agent`): `bun run build`
Expected: exit 0; `dist/src` present. (Build output is one large JSON line on stdout; check exit code, not text.)

- [ ] **Step 2: Run the A2b suites**

Run (from `packages/agent`): `bun test --timeout 5000 tests/stopped-source-capture.test.ts tests/bun/lifecycle-state.test.ts tests/runtime-config-rebind.test.ts`
Expected: all pass, 0 fail. `stopped-source-capture` preparation has a known 60 s `beforeAll` budget risk on Windows (Review Focus 1): on timeout/failure, capture the exact phase and stop — do not retry without localization.

- [ ] **Step 3: If a failure is localized inside A2b scope, fix minimally and re-run**

Only on reproduced failure with cause inside the A2b correction route: smallest causal change in the owning file, then re-run Step 2 plus `bun bin/bun.ts run check:fast:pinned`. UNKNOWN outcomes from the failing run are preserved as evidence, never replayed.

### Task 3: Static gates on the clean revision

**Files:**
- Test: `packages/agent/TESTING.md` gate commands

- [ ] **Step 1: Format and fast checks**

Run (from `packages/agent`): `bun bin/bun.ts run format:check:pinned` and `bun bin/bun.ts run check:fast:pinned` and `bun bin/bun.ts run lint:anti-slop:pinned`
Expected: all exit 0 (they were green at `95d34a20c` during wave-6 integration; this re-run binds them to the evidence revision).

### Task 4: Record evidence and close A2b.1 in the queue

**Files:**
- Create: `.agent/work/a2b1-source-verification-20261222/WORK.md`
- Modify: `packages/agent/docs/next-actions.md` (first-result paragraph after the Agent execution queue table, approx lines 26-29)

**Interfaces:**
- Consumes: Task 2/3 results with exact revision, counts, timings.
- Produces: A2b.1 Source evidence recorded; A2b.2 Runtime remains open (needs an allowed delivery of this revision; v0.1.37 is `cedf7bd9`, not this HEAD).

- [ ] **Step 1: Write the work record**

Capture: revision, B4 commit ancestry, per-suite pass/skip/fail counts and durations, pilot-baseline citation for `host-state.test.ts`, static gate results, and any localized defect with its fix commit if Task 2 Step 3 fired.

- [ ] **Step 2: Update `next-actions.md` in place**

Add one current-state sentence to the first-result paragraph: A2b.1 Source evidence passed on the recorded revision with the named suites; A2b.2 Runtime stays open pending an allowed delivery of that revision. No chronology entries, no past-tense history log.

- [ ] **Step 3: Commit and push**

Run: `git add packages/agent/docs/next-actions.md` (plus any Task 2 Step 3 fix files), commit `docs(agent): record A2b.1 Source verification evidence`, push `origin main`. Pre-commit hook must pass without bypass; clean `dist` first via `bun bin/bun.ts run clean:dist:pinned` from `packages/agent`.
