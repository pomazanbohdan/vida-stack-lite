# vp-mode — improvement tasks

Status: proposals recorded 2026-12-11 from live retrieval experiments. Implementation
requires owner agreement per `packages/powers/AGENTS.md` hard boundaries; this file
records candidates, it does not authorize changes.

## Origin experiments

- A generic self-selection run by a local model (ThinkingCap Qwen4 35B A3B on Basalt)
  retrieved 10 instructions through this procedure and produced a usable hardbench
  bug report, but missed negative-quantity guards in `commit_sale`/`add_stock`, the
  cache del race, and several intent-debatable items.
- A direct-selection run with six preselected instructions (including
  `separate-shared-state-before-serializing`, `cross-examine-a-non-trivial-decision`,
  `scan-the-pattern-checklist-before-forming-a-hypothesis`,
  `design-the-cache-deliberately`, `make-illegal-states-unrepresentable`,
  `check-the-semantic-shape-and-coerce-to-the-safe-default`) closed the inventory
  and cache-race gaps, which proves the missing atoms exist in the corpus.
- Orchestrator searches during the same work hit dictionary gaps:
  `concurrency` resolved off-intent, `rounding` resolved to revision-round patterns,
  `aliasing` searches went ambiguous, and `cache expiry eviction` resolved to
  `reuse-cached-sources-safely`.

## Strengths to preserve

- `--strict` weak/ambiguous handling with materialized fallbacks worked in practice.
- Rows-only ID selection prevented invented IDs; an agent correctly refused a
  corpus file that never appeared in a returned row.
- One compose-backed `get` with mandatory and transitive dependencies avoided
  partial bundles.
- The receipt `rows` field is a strong anti-hallucination check.

## P0 — selection quality

### VP-T1. Require intent decomposition from target risk facets

- Problem: `skills/vp-mode/SKILL.md` asks the agent to bind evidence and extract literal terms,
  but never requires deriving intents from the target's own risk surfaces. The
  generic run formed process intents (review, debug, verify) and missed
  validation, state, and cache facets entirely.
- Proposed change: add a mandatory pre-search step. List the target's modules,
  classes, and risk facets (for code audit: security, state/lifecycle, money,
  concurrency, validation boundaries, expiry/counting). Create one intent per
  facet, with domain nouns taken from the target artifacts. Record facets with
  no search and the reason.
- Done when: the procedure shows the intent table step before the first search
  call, and a worked facet-to-intent example exists in `skills/vp-mode/references/examples.md`.

### VP-T2. Make carrier members explicitly selectable

- Problem: search rows are dominated by `module-*` carriers whose selectable
  atoms appear only in the `members:` suffix. Step 4 says IDs come from rows
  but never states that matched member atoms are selectable IDs, or that carrier
  IDs never are. A live run wasted its first `get` on carrier IDs and recovered
  only by improvisation.
- Proposed change: state the rule in `skills/vp-mode/SKILL.md` step 4. Prefer a CLI change that
  expands matched member atoms into their own rows.
- Done when: a fresh agent can select any `=matched` member atom without a
  failed first `get`.

### VP-T3. Make the receipt reproducible from the deliverable

- Problem: the procedure writes the intent/ID map to a temporary file. A live
  run deleted the temp directory after reporting, so a reviewer cannot re-run
  `check-retrieval.ts`.
- Proposed change: require the map JSON verbatim inside the output artifact
  (report or work record), not only in a temp file.
- Done when: the documented receipt flow can be re-run from the deliverable
  alone.

## P1 — dictionary and search output

### VP-T4. Close dictionary gaps and false friends

- Problem: no tag names thread-safety or shared-state concurrency; no tag names
  defensive copy or aliasing; no tag names decimal rounding or money precision;
  cache expiry searches resolve to reuse-of-cached-sources. False friends are
  live: `rounding` matches revision rounds, `shared` matches shared-room context.
- Proposed change: add capability or pattern tags with aliases for thread-safety
  and shared mutable state, cache eviction and staleness bounds, defensive copy
  and aliasing, and decimal/money rounding. Until tags exist, sanction the
  fallback that worked in practice: pick a matched member atom from a related
  capability row and declare that capability in the receipt map.
- Done when: searches for `thread safety shared state`, `cache eviction size
  staleness`, `defensive copy aliasing mutation`, and `decimal rounding money`
  each resolve to a naming tag or a documented fallback path.

### VP-T5. Enrich search rows for the selection decision

- Problem: a row carries only an ID and a one-line donor description.
  `Applies when` and `Does not apply when` obligations appear only after `get`,
  so selection is blind. Stack-specific carriers also surface for unrelated
  stacks and must be filtered by judgment alone.
- Proposed change: add compact per-row fields (applicability tags, mandatory
  dependency marker, approximate byte size) to search output, or sanction a
  small inspect `get` stage before the final compose call.
- Done when: an agent can reject a row for wrong applicability or stack without
  spending the single compose call.

### VP-T6. Add a per-intent saturation rule

- Problem: the CLI warns that a page is a sample, not a ranking, and the
  procedure says to page when an intent is missing. Nothing defines when to
  stop paging, accept one atom for an intent, or move to the next intent.
  Live runs needed page 2 for at least one selected atom.
- Proposed change: per intent, search until at least two selectable atoms are
  seen, or two pages are read, or a tags fallback was used. Record the stop
  reason per intent in the retrieval log.
- Done when: the procedure defines the stop rule and the log format shows it.

### VP-T7. Document structured output for the resolved line

- Problem: the procedure depends on parsing `resolved:`, `weak match`, and
  `ambiguous:` lines on stderr. The CLI accepts a `--json` switch for some
  commands, but `skills/vp-mode/SKILL.md` never mentions it. Shell captures also carried ANSI
  colour codes in those lines.
- Proposed change: document the structured mode in the procedure and prefer
  it for agent consumption; keep stderr prose for human diagnostics.
- Done when: an agent can obtain resolution kind, capability, and pattern as
  fields without parsing prose.

## P2 — guidance load and examples

### VP-T8. Inline the profile error triage

- Problem: profile policy alternatives, carriers, and refresh rules live only
  in `skills/vp-mode/references/profile.md`. The main procedure cannot proceed with a profile
  error without loading that reference.
- Proposed change: add a short decision table to `skills/vp-mode/SKILL.md` (missing profile
  stops; `profile_refresh_required` goes to vp-setup; unresolved conflict goes
  to negotiation) and keep details in the reference.
- Done when: the triage fits in the main file and matches `skills/vp-mode/references/profile.md`.

### VP-T9. Add bundle size budgeting before get

- Problem: the bundle limit (20 instructions, 64000 bytes) is stated without a
  pre-get size estimate. Live bundles ran about 0.9-1.4 KB per instruction, but
  carriers and dependency closures vary.
- Proposed change: give a rough bytes-per-instruction budget and require
  counting mandatory dependencies before the single `get` call.
- Done when: the procedure shows the estimate step and the overflow remedy
  (reduce IDs by intent priority, never trim dependencies).

### VP-T10. Add worked intent tables beyond PR routing

- Problem: `skills/vp-mode/references/examples.md` covers PR routing only, per `skills/vp-mode/SKILL.md`.
  Agents working on code audit or diagnosis tasks must invent term translation
  unaided, including translating task nouns from other languages into the
  English dictionary vocabulary.
- Proposed change: add two worked tables to `skills/vp-mode/references/examples.md`: one code
  audit intent table over risk facets, one term-translation table for
  non-English task wording, including known false friends (`round`, `shared`,
  `cache`).
- Done when: both tables exist and `skills/vp-mode/SKILL.md` points to them generically, not
  only for PR requests.
