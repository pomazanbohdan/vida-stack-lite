# T2a Binding-Relation Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce the T2a evidence-only audit: classify every no-lineage `validateWorkSessionBinding` caller by `corrective_execution` reachability, verify resolved-context supply at lineage-capable sites, disposition the partial `successorJoined` site, and size the A1b trigger inputs — without authorizing or making any implementation change.

**Architecture:** Read-only census over current HEAD using text/AST-assisted extraction (call-site argument capture, guard-context scan), followed by manual classification per site. The R4 census in `generic-mechanisms.md` is the baseline to re-verify, not to trust: line numbers and counts are re-derived on this revision. A separate appendix censuses the duplicated `fenceBinding` computations (Rebind task prerequisite) without changing shared predicates.

**Tech Stack:** Bun pin 1.4.5 (no code execution needed beyond grep-class tools), Python census scripts, `vex usages`, `ast-grep run` cross-checks.

**Spec:** `packages/agent/docs/next-actions.md` Runtime Task 6 generic mechanisms (T2a item 2) and Rebind section; `.agent/work/agent-flow-reactualize/generic-mechanisms.md` Revision R4 §B (lines 118-224 census, lines 365-376 T2a timing/scope) and §B API requirements (lines 326-363); `.agent/work/agent-flow-reactualize/S1-order.md` sequence (A2b → T2a → A1b).

## Global Constraints

- Evidence-only: T2a authorizes no implementation. No `src/` or `bin/` code changes in this task; the only tracked writes are the plan, the work-record evidence summary in `next-actions.md`, and this plan file.
- Lineage is consulted only when `corrective_execution` is present; classification is by execution-presence/reachability, never by site presence alone.
- Ambiguous successor + initial/configured receipts deny even when a digest matches (existing ambiguity fence) — the audit must not recommend weakening it.
- `null`/absent lineage is legitimate only where the audit proves no `corrective_execution` reachability; lineage-capable paths must supply resolved receipt context (receipt + identity + attempt + work) through the Host reader prerequisites.
- The S-K case (relation EQUAL with a validated successor proof present) must not be attested away in any recommendation.
- Frozen Source between Checkpoint A and B2 is not a constraint on this audit (no Source writes), and no placement conclusion in this audit authorizes a separate pre-A1b predecessor cycle.

## Review Focus

1. A no-lineage caller reachable with `corrective_execution` present but without resolved receipt context — latent denial or false admission at a new consumption site (the A1/A2 recurrence class).
2. `successorJoined` (final-assurance) retiring prerequisites on a partial digest-only check — whether upstream validation already performed the full join (document) or retirement must tighten (implementation, not T2a).
3. Ambiguous-receipt denial weakened by any proposed EQUAL attestation.
4. S-K same-config successor attested as proof-absent EQUAL, dropping a validated proof.
5. A1b trigger sized from an assumed boundary instead of the confirmed A1b draft (three-site count is sizing evidence only, not authorization).

---

### Task 1: Re-census binding-consumption sites on current HEAD

**Files:**
- Read: `packages/agent/src/orchestration/work-session-binding.ts`, `packages/agent/src/orchestration/historical-corrective-rebind.ts`, `packages/agent/src/host-state.ts`, `packages/agent/src/orchestration/final-assurance.ts`
- Create: `.agent/work/t2a-binding-relation-audit-20261222/WORK.md` (evidence record, updated by later tasks)

**Interfaces:**
- Consumes: R4 census lists (22 direct `validateWorkSessionBinding` calls = 20 without lineage + 2 with; 3 no-lineage `...AndReturnCorrectiveAuthority` callers; 7 direct matcher calls in 6 files).
- Produces: current-HEAD site list with per-site argument shape (lineage argument present/absent), feeding Task 2 classification.

- [ ] **Step 1: Capture call sites mechanically**

Run a Python census over `packages/agent/src` and `packages/agent/bin`: every `validateWorkSessionBinding(` and `validateWorkSessionBindingAndReturnCorrectiveAuthority(` call with balanced-paren argument capture and top-level argument count; every `readHistoricalCorrectiveSuccessor` consumer; the authorization/preparation matcher definitions and external calls in `historical-corrective-rebind.ts`; `successorJoined` definition and its retirement consumer in `final-assurance.ts`.
Expected: counts reconciled against R4 (22 + 2-with-lineage included in the 22; AndReturn callers re-counted on this revision).

- [ ] **Step 2: Cross-check with vex/ast-grep**

Run: `vex usages validateWorkSessionBinding --filter-path <file>` for the largest files, and an `ast-grep run` pattern for the call shape.
Expected: site sets agree with Step 1; discrepancies are listed, not silently dropped.

### Task 2: Classify no-lineage callers by execution-presence

**Files:**
- Read: each Task 1 call site ±30 lines (guards: `corrective_execution` presence checks, `correctiveJournals` fallbacks, explicit exclusions, retained-evidence branches)

**Interfaces:**
- Consumes: Task 1 site list.
- Produces: per-site classification — `unreachable-with-corrective_execution` (harmless-by-construction, guard cited), `lineage-capable` (resolved context supply verified or missing), or `undecided` (needs A1b boundary, Task 4).

- [ ] **Step 1: Extract guard context per no-lineage site**

For each no-lineage call, record the nearest upstream guard lines (presence checks, branch conditions, comments asserting exclusion) verbatim with file:line.

- [ ] **Step 2: Classify and verify resolved-context supply**

Lineage-capable sites: identify how receipt+identity+attempt+work context is obtained (Host reader `readHistoricalCorrectiveSuccessor` prerequisites: receipt integrity + exact identity/attempt) or record its absence as a finding. Unreachable sites: cite the guard that excludes `corrective_execution`.

### Task 3: Disposition successorJoined, archive comparator, and Host authority family

**Files:**
- Read: `packages/agent/src/orchestration/final-assurance.ts` (`successorJoined` approx current :1656, retirement consumer :1672, archive comparator), `packages/agent/src/host-state.ts` (`#historicalCorrectiveLineage`, `#correctiveAuthority`), `packages/agent/src/orchestration/source-preflight-operations.ts` (context reassembly sites)

- [ ] **Step 1: Trace successorJoined upstream validation**

Record exactly what was validated before the partial digest-only check (receipt non-null + digest equality) governs prerequisite retirement, and which Host-reader prerequisites (receipt integrity, exact identity/attempt) the retirement path already reuses.
Expected output: disposition `justified-documented` (upstream full join proven, cite it) or `tighten` (name the missing join checks) — as a recommendation only; no code change.

- [ ] **Step 2: Census the remaining family members**

Archive comparator and `#correctiveAuthority` inputs/effects recorded as distinct family members in audit scope, with current file:line.

### Task 4: A1b boundary check and trigger sizing evidence

**Files:**
- Read: `packages/agent/docs/system-specification.md` A1b continuation contract (approx :2272-2282), `.agent/work/agent-flow-reactualize/` A1b draft if present, `S1-order.md` A1b entry

- [ ] **Step 1: Confirm whether an A1b draft boundary exists**

Record: draft present (cite path + boundary statement: unsealed INTAKE, execution-only, no assignments/journal/correction generation) or absent (boundary confirmation pending owner/spec confirmation).

- [ ] **Step 2: Count sizing evidence**

Count lineage-capable consumption sites (Task 2) that lie on the A1b continuation boundary, separately from A1b's own new sites. State explicitly: the ≥3-site T2b-narrow trigger is evaluated at A1b kickoff against the confirmed boundary; this audit supplies sizing evidence only and authorizes no pre-A1b cycle.

### Task 5: fenceBinding appendix census (Rebind prerequisite)

**Files:**
- Read: `packages/agent/bin/runtime-config-rebind.ts` (`fenceBinding` definition + call sites), `packages/agent/src/orchestration/historical-corrective-rebind.ts` (definition + call sites)

- [ ] **Step 1: Compare the two computations**

Extract both function bodies, normalize whitespace/comments, SHA-256 each, and list all call sites of each. Record byte-identical or the exact divergence. No shared-predicate changes (implementation is the separate Rebind task).

### Task 6: Record evidence, update queue, commit

**Files:**
- Create: `.agent/work/t2a-binding-relation-audit-20261222/WORK.md` (census tables, classifications, dispositions, hashes)
- Modify: `packages/agent/docs/next-actions.md` (T2a item in the generic-mechanisms list: append the evidence outcome; implementation remains unauthorized by this audit)

- [ ] **Step 1: Write the evidence record**

Include: revision, per-site classification table, successorJoined disposition, A1b boundary status and trigger sizing, fenceBinding hash comparison, and explicit non-authorization of implementation.

- [ ] **Step 2: Update `next-actions.md` and commit**

One current-state sentence on the T2a list item; no chronology log. Commit `docs(agent): record T2a binding-relation audit evidence` with this plan file; push `origin main`. Pre-commit hook must pass without bypass.
