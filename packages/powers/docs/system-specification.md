---
type: System Specification
title: Vida Powers — system specification
description: 'The observable behavior of Vida Powers: the instruction and catalog model, selection operations, routing, methodology profile, materialization, findings and operational rules.'
status: draft
stale_after: '2026-11-19T00:00:00Z'
tags:
- vida-powers
- system-specification
- observable-behavior
sources:
- id: research
  resource: /research/vida-powers-product-research.md
  title: Vida Powers — product concept and architectural baseline
- id: business-requirements
  resource: /business-requirements.md
  title: Vida Powers — business requirements
- id: decisions
  resource: /decisions/index.md
  title: Accepted decisions D1–D13 (and D4b)
generated: { by: codex/gpt-6.1-sol, at: '2026-11-02T11:10:10Z' }
revision: '20'
---

S-level: **what VP does, observably**. The B-level — `business-requirements.md`,
the research output — `research/vida-powers-product-research.md`. Each clause has a stable
ID `SR-nn`; the criteria — in `acceptance.md`. Research rules are not duplicated: here only
normative behavior.

## 1. Instruction

- **SR-01.** An instruction is an `.md` file with frontmatter: `instruction_id` (kebab-case, stable, not reused, = the file name), `title`, `summary`, `revision` ≥1, `status` (`active`/`disabled`). These are the canonical field names; the encoding of the fields in the frontmatter and the exact composition of the catalog are defined by this specification, `config/vpinstruction.v1.2.schema.json` and `config/vpcatalog.v1.schema.json`.
- **SR-02.** Two dimensions of tags: `capability_tags[]` (what to do) and `pattern_tags[]` (which methodology). A tag ≠ an agent/skill/step/permission.
- **SR-03.** A tag is kebab-case with at least two meaningful components; abbreviations — aliases, the canonical tag dominates. An alias is one word or a short phrase and maps to exactly one canonical tag; a phrase alias exists to connect a natural multi-word intent to an existing tag, never to introduce a second concept. A new alias is added with a recorded natural intent and a collision check: two aliases that normalize to the same resolver key may not target different tags.
- **SR-04.** An active instruction has ≥1 capability tag and ≥1 pattern tag; an absence is closed by an **explicit exception entry with a reason**.
- **SR-05.** Each tag has a description in the catalog vocabulary; a tag without a description — a validation error.
- **SR-06.** Mandatory fields: `conditions`, `artifact_contract`, `compatibility` (`excludes`, `requires`), `provenance` — a **list of sources** (donor, license, revision, path); an instruction may have several sources after merging duplicates. The other composite fields are encoded by flat prefixed keys (`conditions_applies_when`, `artifact_contract_output_type`, `compatibility_excludes` and so on) — without nested maps; the source list — as lines `donor=…; license=…; revision=…; path=…`. Additionally permitted are the **optional** fields `roles[]` and `products[]` — carriers of the search dimensions by role and by product (SR-10, SR-70); an absence or an empty list means "applicable to any role/product". The current reader and corpus checker accept VPInstruction/v1.2 only; the corpus transition remains incomplete. Future VPInstruction/v2 remains reserved for H2 and preserves v1.2 metadata. Roles/products and all current fields keep their meanings.
- **SR-07.** `provenance` is mandatory and has at least one source. Each source — a line `donor=…; license=…; revision=…; path=…`; the license and the revision come from the donors manifest, and `revision` **must equal** `donors.yaml[donor].head_sha`. Without provenance an instruction is not accepted. Merging duplicates preserves all sources in one instruction, selects the better terminology and raises `revision`.
- **SR-77.** The body of a corpus instruction is the normative text of its donor in the original language, reduced to an atomic norm. Only these edits are permitted: cutting the parts that are not relevant to the norm, merging duplicated sentences, replacing donor names with neutral ones, moving the binding to the norm, and adding an explicit step that states what is considered done. A translation, an invented rule, a weakened strictness, an added requirement the donor does not have and a dropped constraint are defects. The fidelity of a body to its donor is checked by the corpus audit (`scripts/audit.ts fidelity`): a body line whose token run is not found in a declared donor file is reported for review, and the review — not the count — decides. (D11)
- **SR-08.** `artifact_contract` is mandatory. For instructions that produce a result, `artifact_contract_output_type` and `artifact_contract_verified_by` are non-empty, `artifact_contract_required_data` may be empty. For guidance instructions, `artifact_contract_output_type` = `none`, `artifact_contract_required_data` is empty.

## 2. Catalog operations

- **SR-09.** `catalog.tags` → the available capability/pattern tags with descriptions, in a stable order; without instruction texts.
- **SR-10.** `catalog.search` by a set of capability tags, pattern tags, identifiers, role, product and/or application conditions (SR-70) returns **only metadata** (ID, title, short description, tags, revision) — no full texts. The filters combine: tags within one dimension — "at least one", between dimensions — "and"; role, product and conditions — a conjunction. catalog.search also accepts optional instruction_forms, domains and classification_statuses arrays under SR-92. Existing calls without these dimensions preserve their exact IDs, deterministic ID order and metadata output shape. This addition provides explicit metadata filtering, not a natural-language or ranked full-text query.
- **SR-11.** `catalog.get` → the full text of the **exactly specified** instruction; an unknown ID — an error, not an empty result.
- **SR-12.** `catalog.compose` → the found + mandatory + transitive dependencies, after a compatibility check and removal of duplicates.
- **SR-13.** Mandatory and dependent instructions are not discarded because of a relevance score; the registry limits of the research contour do not extend to VP.
- **SR-14.** An `excludes` conflict (in either direction) → an error with the name of the conflicting pair; an unknown or disabled dependency → a separate error. A pair declared as **opposing** (D12) — the two instructions name each other and share one theme pattern tag — is reported with both names; where the pair is the alternatives of one profile group, the active alternative enters the bundle and the other does not.
- **SR-15.** The catalog = instructions (`.md` + frontmatter) + the machine manifest `VPCatalog/v1` (`catalog.json`: identity, tag vocabulary, aliases, exceptions); `revision` describes the content, the package version is a separate value.

## 3. Decision Provider

- **SR-16.** `decision.evaluate`: input — the operation, the product, the task context, tags, the **already admissible candidates**; output — the selected IDs, the score, the justification, the identification of the provider, the refusal marker and reason. In v1 the scoring is **deterministic**: the operation returns a shortlist or a refusal reason (no candidates, unknown candidate ID, candidate outside the admissible, malformed format); semantic scoring remains with the skill (D5), an external provider — a host capability.
- **SR-17.** Implementations: the master LLM of the agent (typical) and an external provider, if the host configuration specifies it. There is no tie to a vendor API.
- **SR-18.** **Agent Fallback is mandatory:** unavailability, timeout, API error, malformed format, unknown candidate ID, insufficient confidence → the choice passes to the main agent; scope, policy and validation remain in force.
- **SR-19.** Fallback does not replace a choice that belongs to the user.
- **SR-20.** The source of the decision, the selected IDs and the fallback reason are materialized.
- **SR-21.** The relevance threshold is calibrated **per operation**; for an uncalibrated operation it is not applied, and the result is marked as uncalibrated. A high score ≠ proof of correctness, permission or completion.

## 4. Routing

- **SR-22.** Routing = **LLM selection** → **agent formation** according to a fixed reference (the catalog) → **flow level** (`Full` / `Medium` / `Light` or another profile).
- **SR-23.** The formed agent receives: role, task contract, effective methodology, Work Scope, materialization requirements, references to artifacts.
- **SR-24.** Routing does not compile an execution graph: the route belongs to VIDA Core/Mastra (Runtime) or to the host agent (Standalone); VP provides only a description of the admissible options (`workflow.options`).

## 5. Methodology profile

- **SR-25.** The profile (`VPMethodologyProfile/v1`): selection groups (`testing-sequence`, `review-strategy`, `architecture`, `delivery`, `approval-policy`, `context-degradation-policy`), active alternatives, compatible additions, conditional dependencies. The groups and their alternatives are declared by the **profile**; an instruction binds to a group through its `pattern_tags`, and **each alternative has its own pattern tag** (the shared group tag is a search marker, not an alternative). The resolved (effective) profile — `VPEffectiveProfile/v1` (D10). Groups with a product policy have an **explicitly declared** active alternative in the source profile (`default`); for groups where the choice is made by the user, `default` is forbidden (D10 §1).

Canonical profile/schema metadata reused by compose is bound to the exact current bytes of both files, decoded with strict UTF-8. Changed bytes require validation before reuse. An unreadable, ill-formed UTF-8 or invalid replacement fails closed; a prior cached parse cannot make that replacement valid. This does not replace the caller's agreed task snapshot under SR-67.
- **SR-26.** The groups are independent; alternatives in one group are mutually exclusive. The current user-choice `approval-policy` alternatives are `approval-policy-choice-proceed` and `approval-policy-choice-gate`, and the `context-degradation-policy` alternatives are `context-degradation-signals` and `context-degradation-measured`; compatible additions are admitted only where the profile declares them.
- **SR-27.** Inheritance is explicit and selective by stable IDs; implicit full inheritance through a shared repository is not applied.
- **SR-28.** A local override has priority over the inherited one without repeated confirmation; two contradictory inherited alternatives → a block with a request to the owner.
- **SR-29.** A task-scoped override is a one-off agreed exception for a task and a product: it is recorded, passed to child agents; it does not change the permanent profile, other products, permissions or security gates.
- **SR-30.** Live Inheritance: references to stable IDs without version pinning; a change of behavior = a **new pattern ID**, not a substitution under the same ID.
- **SR-31.** The flow level, applicability and requirement level (`required`/`conditional`/`optional`) are separate properties. `Light` does not skip mandatory AC, materialization and mandatory gates; `Full` does not mean performing all stages.
- **SR-32.** The roles (Researcher, Analyst, Decision Reviewer, Requirements Specialist, Test Designer, Implementer, Automation Tester, Manual/UI Tester, Independent Reviewer, Verifier) are formed as needed; the requirement level of a role ≠ actual participation. Independent verification is not replaced by the author's self-review.
- **SR-33.** One profile schema — different carriers: Runtime → a section in `.vida/project.yaml` after the approved cutover (D8); Standalone → the same section in a managed block with a JSON payload in `AGENTS.md` or `CLAUDE.md` (the YAML carrier); host shim → the project config file.

## 6. Two forms of an instruction

- **SR-34.** An instruction has two forms: a **document** (the source; `.md` with frontmatter) and a **registry entry** (derived, for activation). The entry is bound to the document by a digest.
- **SR-35.** A registry entry carries a reference to the source, the content digest, the activation class, conditions (`triggers`/`phases`/`lanes`), `output_schema`, a size limit, a privacy class, a status. A digest mismatch — an activation error.
- **SR-36.** The registry boundaries (entry limit, path template, size limits) are constraints of the system registry, not of the VP model; an extension for VP — a separate runtime request to the agent maintainer.

## 7. Materialization

- **SR-37.** After a content operation a readable result remains, or an explicitly recorded update of an existing one.
- **SR-38.** Three parts: **Content Artifact** (the result), **Artifact Reference** (ID, type, product, binding to scope/work, locator, revision/digest, links), **Action/Event Record** (who, when, did what, checked, approved or could not).
- **SR-39.** `ResearchResult/v1`, `ResearchSynthesis/v1`, `DecisionRecord/v1`, `AcceptanceManifest/v1`, `ImplementationScope/v1`, `WorkItem/v1`, `WorkState/v1`, `LifecycleArtifactReference/v1`, `WorkArtifactReference` are reused; VP creates no parallel versions.
- **SR-40.** Work Item: a stable ID, goal, Work Scope, AC, links (`derived-from`, `informs`, `implements`, `tests`, `blocks`, `supersedes`, `changes`, `found-during`), evidence. The draft is refined in place; after acceptance the scope is frozen; a completed task is not rewritten — a new Work Item is created with a link.
- **SR-41.** The presence/format/digest check and the semantic check are different operations; both are needed to close an AC.
- **SR-42.** A handoff is confirmed only after checking the availability of the output and its compliance with the contract; the evidence is bound to the revision that was checked.

## 8. Findings

- **SR-43.** A finding records the problem, the evidence, the source, the product, the link to work/scope, the blocking impact. Creating a finding does not authorize a fix.
- **SR-44.** The record is centralized: one writer; subagents return structured messages; in Runtime the record goes through the state owner.
- **SR-45.** Deduplication: identity → deterministic search (ID, fingerprint, context, provenance) → semantic candidates → equivalence check (reproduction, context, evidence). A location match or a high score is insufficient; ambiguity is not merged; a repeated delivery creates no event.
- **SR-46.** The history is append-only: primary observations are not deleted, a merge is a separate event.
- **SR-47.** `findings` in a research document are research statements, not entries of the defect registry.
- **SR-78.** The severity of a finding is expressed on one scale across the corpus: Critical, Important, Minor. An instruction that states a finding severity uses these three labels and keeps the criteria of each level. A risk scale, an effort scale and a status vocabulary keep the donor's own labels. (D13)

## 9. Join and Lifecycle Scope

- **SR-48.** `blocking` — the parent stage waits for the result and its acceptance; `non-blocking` — does not delay the completion of the parent stage. Errors and unfinished results are recorded and returned to the owner.
- **SR-49.** `non-blocking` does not lower the requirement level: a result needed for an AC or a gate cannot be optional.
- **SR-50.** Lifecycle Scope: `parent`, `workflow`, `independent`. For each scope the owner, the identity, the place of the result, the observable state, the completion/cancellation mechanism are defined.
- **SR-51.** Start ≠ completion; a cancellation request ≠ proof of a stop; a preserved context ≠ proof of ongoing execution.
- **SR-52.** Work Scope — the volume, Lifecycle Scope — the duration; no lifecycle model expands the Work Scope; in Standalone there is no durable execution infrastructure of its own.

## 10. Scope-First

- **SR-53.** Instructions, routing and nested tasks are limited by the Work Scope; methodology, coverage/security considerations, a relevance score and the status of an independent agent do not give the right to expand the scope.
- **SR-54.** Finding classes: a bug within the work — fixed within it; an AC blocker outside the authority — a blocker and a permission request; a third-party bug that does not block — a separate finding; an improvement/optimization — a separate entry; under the agreed auto-fix policy, third-party work — separately after the main one.
- **SR-55.** Without standing permission, a proposal to fix a third-party problem is an optional human loop after the main work.

## 11. Operational rules

- **SR-56.** `vp-setup` is idempotent: a repeated run on unchanged input creates no duplicate blocks, hooks, entries or canonical documents.
- **SR-57.** `vp-setup` does not change files of the installed agent package; the root `AGENTS.md` of the agent is generated from the package template and is not edited.
- **SR-58.** Bootstrap passes minimal rules, product identity, methodology and current-artifact references; the whole corpus is not loaded into the session. The composed bundle contains at most **20 instructions** and **64,000 UTF-8 bytes**, inclusive. Measure the sum of each selected instruction's `content` bytes after profile filtering, active-alternative substitution, and full required/transitive dependency closure. `1 KB` means 1,000 bytes. Exclude the tag dictionary, JSON/envelope, instruction metadata, and execution context. Overflow returns `CATALOG_BUNDLE_LIMIT_EXCEEDED` for the whole result; never trim or return a partial bundle.
- **SR-59.** Activation verification: the start of a session, recovery after compaction, the context of a delegated agent. The absence of a host capability is a **limitation**, not an equivalent check. `vp-setup` preserves third-party instructions and the current source map (SR-75).
- **SR-60.** A new or changed hook hash requires native review; a trust entry is not synthesized — a trust GAP is recorded, not bypassed.
- **SR-61.** Recovery after compaction restores the pointers and the state, rather than repeating completed content actions.

## 12. Formats

- **SR-62.** The machine formats that the shipped code reads are JSON (catalog, profiles, registry, work records); YAML — only human manifests. The exception is the format of the instruction itself: `.md` with frontmatter of a limited YAML subset (the product's own format).
- **SR-63.** The code shipped in the skills runs without a build under Bun and Node: only `node:` modules, no external dependencies and no Bun-specific APIs.
- **SR-64.** VP dev tools run under the project runtime (Bun) and may use Bun-specific APIs.
- **SR-65.** One canonical owner per document and contract; parallel copies of normative text are forbidden.

---

## 13. Requirements added by the round 3 validation

This section was added following the results of a comprehensive validation (round 3). Thematically
the clauses belong to §1, §2, §3, §5, §8, §9 — they are placed together so as not to break
the existing numbering.

- **SR-66.** The corpus processing map (`VPCorpusMap/v1`, `packages/powers/corpus-map.json`)
  records for each donor (with a **fixed revision**) and each carrier file
  the result: `converted` (one instruction), `split` (several), `merged` (the merge
  target, `contributed_sources` — the contributing sources), `rejected` (with a `reason`).
  Conversion is idempotent by (donor, revision, path): a repeated run on the same
  revision changes nothing. An instruction without an entry in the map, a map entry pointing to a missing
  instruction, and a `rejected` without a reason — errors.
- **SR-67.** Within an active task the agreed **snapshot** of
  applied instructions applies; the next task may receive a more current compatible
  revision. Changed input invalidates only the evidence bound to it.
- **SR-68.** Changes of instructions are classified by risk: low — a clarification without
  a contract change, auto-acceptance; medium — semantic compatibility, a regression eval
  and an independent review; high — confirmation by a human. A change of semantics is issued as
  a **new pattern ID**, not as an edition of the same instruction. The accepted revision
  records the origin, the authorship, the checks and a separate change entry.
- **SR-69.** The product has a stable identifier independent of the path; shared code
  is not automatically reduced to the methodology of the nearest directory — for each
  covered product its policy, scope and sources are taken into account. Under real
  methodological variability the user's choice is obtained **once** and
  recorded; under an existing recorded policy it is not requested again.
- **SR-70.** `catalog.search` supports filters: capability tags, pattern tags,
  identifiers, role, product and application conditions. In the result — only metadata. Optional instruction_forms, domains and classification_statuses follow SR-92; calls without these filters preserve existing output.
- **SR-71.** Executing a scenario by a UI agent **is not** human acceptance: without the required
  human answer the result remains `awaiting-human-verification`, not PASS.
- **SR-72.** In Standalone the last entry is determined by the agent transparently, without a system
  of rights, lease or reservation; hidden overwriting of others' changes is forbidden, conflicts
  are resolved by the practical means of the host. No lifecycle model expands the
  Work Scope.
- **SR-73.** Search covers the ID, filename, title, body, type, product, tags/labels and
  relations. The full-text index is **derived** and recoverable; it does not duplicate
  the normative documents, and a third-party normative document outside `wiki_root` is indexed
  by reference.
- **SR-74.** Any agent may involve other agents for its own subtasks, in particular
  for research, analysis, preparation of an instruction, testing or review. The right to
  **request** a specialist does not equal the right to **grant** it new authority.
  The workflow graph and the delegation tree are different structures: nested work adds no
  external stages and does not bypass gates. Depth, concurrency and resource limits
  are determined by the execution owner (Runtime or the host), not by VP.
- **SR-75.** `vp-setup` preserves third-party instructions and the current source map; only
  the appropriate VP part of the integration is updated, and an existing Runtime-owned file is not turned into another
  owner of policies.
- **SR-76.** The catalog manifest (`catalog.json`) is the **single listing of the corpus**: for each
  instruction — `instruction_id`, `path` and the `sha256` of the content. A file in `instructions/` that is
  not in the manifest, a file in the manifest that is not on disk, and a digest mismatch —
  errors. The manifest is written only by the converter (the single writer); runtime scripts only read.
- **SR-79.** Delivery manifests declare the shipped `vida-bootstrap`, `vp-mode` and `vp-setup` skills
  through each selected host's supported field shape: Codex compatibility `plugin.json` uses
  `skills: "./skills/"`; Claude and Cursor list `./skills/vida-bootstrap/`, `./skills/vp-mode/` and
  `./skills/vp-setup/`; Claude marketplace output includes the package description at top level.
  Before a host write or successful check, the builder verifies all three `SKILL.md` resources are
  regular files rooted in the package and rejects missing paths or symlink traversal. The portable root manifest has no `skills` field and relies on standard
  `skills/` discovery. The `catalog.json` remains the canonical corpus listing, accessed through the CLI
  and skill; manifests do not copy the catalog or add a vendor-specific catalog field. Local generation
  requires only metadata required by selected host formats and never fabricates missing values. D4b's
  owner-supplied public-release metadata remains a separate publication gate. Current target status and
  deferred E5b gaps are recorded in [next actions](next-actions.md#delivery-target-status-e5ae5b).
  This delivery contract does not imply host readiness for the project-document
  bootstrap in SR-98; adding that source entry does not qualify a delivery channel.
- **SR-80.** Manifest generation owns only files recorded in its package-local ownership ledger and
  whose current SHA-256 matches the recorded digest. It regenerates or prunes only proven-owned files;
  foreign or modified targets conflict before writes. Check mode reconciles ledger digests against present
  outputs: a present output without a ledger entry or with a mismatched digest returns
  `MANIFEST_OUTPUT_CONFLICT`; an initially absent expected output remains `MANIFEST_OUTPUT_MISSING`.
  Missing, drifted and stale outputs remain distinct. Check mode snapshots file bytes and direct-directory
  membership, performs read-only path, skill, ledger and transaction preflight, and rejects corrupt
  ownership or retained transaction state without changing that snapshot. Writes are staged and
  recoverable; an unresolved transaction fences later writes until reconciled.

---

**Synchronization with research.** An S change that changes the intent entails an update of research (§7.1) and an impact assessment on decisions, requirements, tasks and checks (§7.6).

## Project-document bootstrap

- **SR-98.** Project-document adoption reads the single source at
  `skills/vida-bootstrap/`, `skills/vp-mode/` and `skills/vp-setup/` through the
  project sidecar's exact document, corpus, schema and local-tool paths.
  The bootstrap has one orchestrator base, one agent base and seven family
  deltas for the existing sixteen role mappings. A delegated assignment loads
  the agent base plus exactly one family; a base-only selector is inspection.
  The orchestrator role owns the delegation decision and join; it may pause only
  through a host-provided wait/completion mechanism. An agent returns a blocked
  needs-input handoff instead of waiting on its orchestrator, unless
  sub-delegation is explicitly allowed.
  The local bootstrap composer preserves role/name/kind/tag/list and text/JSON
  forms. JSON additionally reports `complete`, `defaulted` and
  `requiresRoleOrFamily`: complete means an orchestrator base or an agent base
  plus exactly one family; defaulted means the no-selector advisory orchestrator;
  requiresRoleOrFamily means agent base-only inspection. Text output remains the
  composed documents only. `--require-complete` rejects an incomplete result with
  empty stdout and `BOOTSTRAP_ASSIGNMENT_INCOMPLETE`. The composer validates
  local registry paths and rejects invalid selectors without partial text. It
  needs no Agent executable,
  catalog, profile or universal
  lifecycle owner; project-mandated policies still apply. The explicit project
  `vida-project-profile.json` is read first; a missing or invalid explicit path
  never falls back to an AGENTS/CLAUDE marker block. Marker compatibility is
  limited to projects without an explicit profile path. Missing required
  documents/family or an operation-required profile stops the dependent action.
  Missing harness skill inventory is not a blocker. Stage outputs and child/
  resumed contexts retain current source/profile and retrieval references;
  document reading, script execution, receipt validation, host activation and
  Runtime acceptance are distinct claims. Powers adds no execution engine or
  Agent runtime/template/config integration in this mode.

  Bootstrap roles apply `request-clarification.md` instruction-first: consult the
  sidecar, applicable instructions, approved decisions and declared conflicts
  before asking; retrieve allowed facts or block/reject deterministic missing or
  invalid data; ask the decision owner only for unresolved material ambiguity,
  conflict, permission or a required manual decision. A declared conflict remains
  open until an authorized decision resolves it. Only dependent work blocks;
  source-attribution evidence is recorded, not inferred; human fidelity and
  admission decisions remain manual, and Powers does not assess legal risk.

## 14. Accepted phased content scope (D14, D15)

The clauses below define future work. They do not change current E4 behavior or prove donor admission, source attribution, implementation, or Runtime acceptance.

- **SR-81.** D14 permits one bounded engineering/UX, product and business instruction pack. Use its selected domains and one canonical instruction catalog. Source selection records one provenance entry per source with donor, carrier path, revision, license label, source SHA-256 and exact locator; it also records domain, exact selection rationale, previous disposition and reason, scope decision and required applicability behavior. A merged instruction retains every source entry. A family label is not an allowlist. Preserve journey exclusions; former domain exclusions remain pending reconsideration and unpublished until individual gates close. Source review, the per-source provenance record and attributable admission are required for each published subset; H1 uses the D18 panel aggregation under SR-100. On a donor update, the stored SHA-256 distinguishes a changed source from an unchanged one; only a changed file makes the instruction stale. A license label is metadata, not legal clearance; Powers does not assess legal risk (D17). General product/business methods do not wait for unrelated H3 typed resources; domain-sensitive applicability still requires H2.
- **SR-82.** An instruction with domain-dependent applicability carries structured facts for framework or package identity, declared version range, runtime, target platform, standard identifier, standard version, and conformance level where relevant. Preserve the donor's original applicability label. Parse version labels under a defined rule before matching; an unparsed label never matches automatically. Distinguish applicable, inapplicable, and unresolved. Missing, conflicting, or unknown required context yields no applicable selection and the visible refusal reason applicability-unresolved. Facts are conjunctive within and across dimensions: multiple values in one dimension (for example `platforms: [ios, android]`) require every listed value in the supplied context and never form a disjunctive any-of match. This filter is independent of compatibility dependencies and opposing-instruction rules.
- **SR-83.** D15 permits only typed palette, font-pairing, style, icon-list, and standards-checklist records. An actionable rule is an instruction; reference data remains a typed record with a stable resource ID, resource type, schema version, revision, provenance, source locator, and content digest. Exact-ID retrieval uses catalog.resource.get through the existing catalog and portable reader. Search returns metadata only; reference records are not automatically retrieved, activated, or included wholesale. The canonical catalog manifest remains the single listing; adding resources requires an explicit versioned manifest/schema migration and does not create a second catalog or activation path.
- **SR-84.** The future processing map accounts for every selected carrier file and every candidate CSV row. Each source unit has a stable identity and an explicit disposition: one or more instruction IDs, one or more resource IDs, merged with retained source locators, or rejected with a reason. Row identity uses a donor entity ID and source key where available; otherwise it binds the canonical source path and a digest of ordered parsed headers and cell values. Keep a separate raw-file digest. Do not use line numbers, trim, case-fold, or Unicode-normalize cell content when computing source identity. Reordering rows leaves identity stable; editing a cell changes its content digest. An identical duplicate is merged with every locator retained or rejected with a reason.
- **SR-85.** CSV parsing is a development-only intake operation over pinned, allowlisted sources. It accepts strict UTF-8, quoted commas, and quoted newlines; empty or duplicate headers are errors. Formula-like or command-like cell values remain inert. The map binds each instruction to its exact source rows and cells and records cell roles. Fidelity review checks meaning, original language, strictness, negation, units, applicability, severity, and exceptions against those cells; token matches elsewhere in the file are not evidence. A human review decides semantic fidelity.
- **SR-86.** The shipped resource reader uses only portable standard APIs and validates canonical containment, rejects symlink traversal, verifies content digests, schema and record type, encoding and size, and marks retrieved text as untrusted source data. It reads only explicitly selected resource IDs; a diagnostic read of one ID is not a qualified composed session bundle. The original CSV and unselected rows are never injected as assets.
- **SR-87.** When resource retrieval is implemented, the existing 64,000 UTF-8 byte cap applies to the sum of selected instruction content and selected resource payloads serialized as canonical UTF-8 JSON. The limit of 20 applies to instructions only. Resource metadata, outer JSON envelope, and execution context remain excluded. Overflow rejects the entire result without truncation or partial output.

- **SR-88.** Development-only Markdown source packets bind donor, pinned revision, canonical carrier path, raw-byte SHA-256 and byte length. Capture rejects malformed UTF-8, retains a leading BOM as U+FEFF, preserves raw newlines and splits display lines on CRLF/LF/CR. Locators are one-based lines with half-open Unicode-codepoint ranges and separate UTF-8 byte offsets. No trimming or Unicode normalization changes identity. Evidence references bind exact artifacts and stage inputs; missing, stale or contradictory evidence blocks reuse. CSV identity remains SR-84, not this Markdown locator contract.
- **SR-89.** Source packets remain preparation artifacts. Deterministic assessment verifies source, selection, decomposition, check and review bindings, but cannot grant authority. Root verifies the per-source provenance record, including SHA-256 and locator, and reconciles the attributable human-fidelity and owner-admission decisions for the exact proposed subset before constructing publication eligibility. Model review or a matching digest cannot substitute for those decisions. SR-100 replaces this rule for the H1 pilot; SR-89 remains the rule for non-H1 source review and H2/H3 admission. Only evidence dependent on changed inputs is invalidated; a scoped delta never becomes a full-source review.
- **SR-90.** The existing converter owns prepared batch compilation and publication. Preserve the signatures and results of convert(specPath, options) and convertMany(specPaths, options), including their legacy sequential partial-success behavior. Prepared publication preflights all specs, IDs, tags, donor revisions and target preimages, compiles catalog/map once, stages immutable outputs and requires exact-plan independent review and Root ownership before writes. A changed donor revision cannot erase stored mappings incidentally. Unknown effects fence retry; reconciliation classifies changed targets as all-old, all-intended, mixed or conflict, and handles no-op targets separately. Several filesystem replacements are not one atomic transaction. Retain before-images, staged outputs and unknown receipts; never infer stopped-writer status from elapsed time.
- **SR-91.** Before claiming donor throughput improvement, record a pre-treatment baseline and matched treatment cohort with identical eligibility, quality/review criteria and reusable evidence, pinned inputs/tools, terminal outcomes, failures, rework and elapsed time. Component fixture timings do not establish end-to-end donor speedup. H1 retains 25 distinct source files and batches of at most 25 until separately reviewed; H2 follows H1 and H3 follows H2 for their respective behaviors.
- **SR-100.** For the H1 25-file Wondelai pilot, D18 replaces the human fidelity review and owner admission loop with three blind Codex Luna review agents — V3 Delphi, V2 Adversarial and V4 Party chat — plus an orchestrator aggregation. Each agent is launched through T3, sees the source, capture and mechanical decisions, and does not see the other agents' outputs. The orchestrator records every agreement and disagreement, resolves each disagreement by citing the source line, and produces the aggregated decisions and admission record for the exact approved subset. The final decisions must pass `checkDecomposition` and retain the exact SHA-256 and line locators. This is delegated model review, not human fidelity. The H1 rights state is a `VPSourceAttribution/v1` record with `rightsLineage: HOLD`; it records license/path/locator and is not a legal clearance or a human rights gate. The delegated gate path is implemented, tested and independently reviewed by T3 Codex/Luna (READY, 0 Critical / 0 Important / 0 Minor); a packet still needs spec drafts, per-source attribution and its exact evidence before eligibility. SR-89 remains the rule for non-H1 source review and for any H2/H3 admission until a separate owner decision replaces it.
- **SR-101.** Every declared human-loop decision point offers the D18 three-protocol algorithm — V3 Delphi, V2 Adversarial and V4 Party chat — before a human decision is requested. The offer states the decision type, scope, required evidence, algorithm version, prompt/configuration identity and limits. The user may decide directly, delegate this one decision, or decline. After a delegated decision, the system asks whether to use the algorithm automatically for that decision type and scope; the answer is a scoped, revocable standing preference recording type, scope, algorithm version, prompt/configuration identity, evidence policy, grantor, date, review cadence and revocation. Exclusions are evaluated first. A preference matches only on exact decision type and scope, with no wildcard, inheritance or fuzzy matching; zero, multiple, stale or changed preferences do not run automatically, and the system offers the human decision and records the ambiguity. A valid preference runs the algorithm automatically and records the same evidence; it does not weaken attribution, audit or exclusions. Changing the type, scope, algorithm version, prompt/configuration identity or evidence policy requires a new answer. The algorithm escalates to the human when evidence is missing, contradictory or a disagreement is unresolved. Delegation is refused for legal/rights/clearance decisions (D17), BR-09 authorization, secrets/access control/security incidents, destructive or irreversible operations, Runtime/user acceptance and human testing (SR-71, BR-12), decisions reserved by law, contract or host policy, and undeclared decision types. A standing preference cannot override an exclusion. New decision types require an owner decision. The offer/preference path is a policy contract until implemented, tested and reviewed; existing human gates remain in force until then.

Reconversion under SR-90 preserves a previously merged disposition when its output is already mapped, and preserves contributed source locators. Adding another output records a split while retaining those locators. This corrects the previous map-replacement behavior without changing public signatures or legacy sequential partial success. Prepared preflight verifies both directions of every selected source-to-spec provenance link before any publication.

### Existing clause clarifications
- **Interpretation of SR-16 and SR-20.** Current v1 refusal triggers remain exactly four: no candidates, unknown candidate ID, candidate outside the admissible set, and malformed format; the current codes are no-candidates, unknown-candidate, candidate-not-allowed, and invalid-format. The fifth code applicability-unresolved is a future extension for SR-82 only. Once that phase is implemented, SR-20 also materializes this reason and the unresolved context; it is not a current E4 behavior.
- **Interpretation of SR-58.** The current 20-instruction / 64,000-byte contract remains. After D15 retrieval is implemented, the 20 cap still counts instructions only and the 64,000-byte sum also counts selected canonical UTF-8 JSON resource payloads. Overflow still rejects the whole result.
- **Interpretation of SR-62 through SR-64.** Shipped readers consume JSON, typed JSON records, and Markdown frontmatter; they never read CSV. Only pinned-source development intake may parse CSV, using the project runtime. Shipped skill code stays dependency-free and portable under Bun and Node; Bun-specific APIs remain limited to development tools.
- **Interpretation of SR-70.** The future application filter is structured framework/package identity, version range, runtime, platform, standard identifier and version, and conformance level where relevant. It preserves source labels and never infers an unparsed range.
- **Interpretation of SR-73.** Resource bodies are not copied into the generic derived full-text index; typed resources are selected by exact ID and only metadata may appear in search.
- **Interpretation of SR-76.** catalog.json remains the single canonical listing. A versioned schema migration adds typed resource entries to that manifest before resource code; no second catalog is allowed.
- **Interpretation of SR-77.** CSV-derived instructions bind fidelity evidence to exact source rows and cells under SR-85. A token match elsewhere in a file cannot stand in for source-cell proof.

## 15. Faceted instruction metadata (D16)

- **SR-92.** The existing catalog, converter and corpus checker own instruction classification, optional facet filters, generated browse and metadata-only migration as follows.

VPInstruction/v1.2 is the approved clean-cutover format. The reader and checker enforce v1.2; corpus conversion and complete integration remain pending. Its descriptive approach axes are `execution` (solo, delegated), `remediation-timing` (none, immediate, after-review), and `review-requirement` (none, independent). The effective profile remains the normative policy owner. Metadata grants no permissions; host and runtime permissions apply. Absent both fields, or an absent dimension row, means unassessed. Marker v1.2 alone does not imply assessment. Assessed states are declared (one or more unique vocabulary values), unknown (insufficient evidence), not-applicable (assessed irrelevant), and no-decision (assessed no preference).

`approach_assessments` and `approach_body_sha256` occur together or both are absent. Rows are unique strings with exactly four distinct keys, separated by `; `: `dimension`, `state`, `evidence`, and either `values` for declared or `reason` for the other states. Keys may occur in any order. Keys use lowercase letters and hyphens; values are nonempty and cannot contain semicolon, equals, CR or LF. Declared values are comma-separated without spaces; reasons must contain non-whitespace. Evidence is `body:start-end`, decimal UTF-8 byte offsets with no leading zero except zero, start inclusive and end exclusive, nonempty and on code-point boundaries. Frontmatter list rows require double quotes because evidence contains a colon; the frontmatter parser supports only escaped double quote and escaped backslash.

The digest and spans cover UTF-8 bytes of `Frontmatter.body` after the existing parser removes the delimiters and leading blank lines. The parser handles an initial BOM; CRLF in the retained body remains unchanged. The raw instruction SHA covers the entire source file; the approach hash covers only this body. Schema validation checks paired fields and identical row duplicates; full semantic validation MUST call the approach parser, including vocabulary, per-dimension uniqueness, hash and byte boundaries. A matching digest does not prove claim relevance; independent semantic review does.

Approach-filtered search retains unassessed, unknown, not-applicable and no-decision records; it excludes only declared values disjoint from the task selector. A required seed or effective mandatory dependency with a declared conflict causes get to fail atomically. Profile substitution checks the active replacement rather than the inactive dependency. Unknown never suppresses D12 exclusions. Future H2 VPInstruction/v2 preserves v1.2 metadata without a dual-runtime or backward-compatibility commitment.

The supported forms are principle, decision-rule, procedure and checklist. A principle guides judgment; a decision-rule expresses a conditional choice or obligation; a procedure requires an ordered action sequence; a checklist enumerates checks without a required order. Domains are engineering, design-ux, product, business, research and operations. Domains are multi-valued and have no implicit primary order.

VPInstruction/v1.2 uses flat frontmatter fields schema, classification_status, instruction_form, domains and classification_reason. A classified record requires exactly one supported form and one or more unique supported domains; classification_reason is absent. An unclassified record requires a nonblank reason and forbids instruction_form and domains. Unsupported values, duplicates and invalid state combinations are rejected. Legacy records require migration; they are not silently normalized by the current reader.

The instruction_forms, domains and classification_statuses filters accept nonempty arrays of distinct supported values. Status values are classified and unclassified. Values within one dimension combine with OR; supplied dimensions and existing filters combine with AND. A no-facet query includes every otherwise matching active unclassified instruction. A form/domain filter excludes unclassified records. An explicit unclassified status filter selects them. Filters never infer applicability or create compatibility edges.

The generated browse result contains form groups, domain groups and an unclassified group. Each group carries its value where applicable, count and canonical instruction IDs. Only verified active catalog entries contribute. Groups and IDs use deterministic ordering; each ID appears once within a group. Domain counts are non-exclusive across groups. Browse is derived from the existing catalog and verified instruction metadata; no second editable catalog, file copy or persistent text index is introduced.

Search returns its existing metadata fields. Exact get behavior, required/dependency closure, exclusions, profile policy and the 20-instruction/64,000-UTF-8-byte compose limits remain governed by their existing contracts. A facet selector cannot remove a required dependency from compose closure. Disabled, malformed and digest-mismatched inputs retain current errors and cannot produce accepted partial output.

The metadata preparation entry in scripts/convert.ts accepts only existing catalog IDs, their exact current file hashes and valid classification assignments. Each batch contains 1–25 unique IDs. Paths derive from the catalog. The entry returns the existing prepared-publication handle and reuses applyPreparedBatch, reconcilePreparedBatch, ownership, Root-observed independent review, CAS, immutable stages/backups and unknown-effect fencing. It does not create or weaken EligibleSource; existing donor-source preparation and rechecks remain unchanged.

A changed classification advances the instruction revision once and updates the actual file digest. Direct conversion and metadata batches increment the catalog revision once per changed instruction. IDs, paths, Markdown body suffix bytes, provenance, source contributions, all other metadata values and corpus-map bytes remain unchanged. Inputs, classification evidence, current policy/configuration, target preimages and intended outputs are bound to the exact prepared plan. A no-op does not fabricate a revision or write. Partial or unknown effects remain fenced until Root reconciles observed state; several file replacements are not one atomic transaction.

Before rollout, the 40-ID trial freezes raw/body hashes, classifications, 24 explicit query selectors, relevance judgments, split, targets and measurement protocol. Six queries are calibration and 18 are heldout; each language has 12 descriptions. Query descriptions are labels for explicit metadata queries, not input to a language-understanding engine. Baseline precedes measured Source changes. The same content cohort is compared under bound old/new representations; changed frontmatter digests are expected. Unknown judgments stay explicit. Full-corpus recall, a speedup or a bottleneck is not inferred from fixture timings or the small trial.

After the reviewed trial, every catalog ID in the frozen 2,510-entry rollout cohort has exactly one source-bound classified or unclassified disposition. Each label cites actual body/conditions evidence; uncertain content is not paraphrased or forced into a class. Model-derived classification and Beam/Root technical review do not constitute human fidelity, donor admission or Runtime acceptance. The final strict corpus check verifies complete coverage and unchanged invariants; package quality thresholds remain unchanged.

## 16. Compact instruction-discovery CLI

- **SR-93.** The package-owned CLI and vp-mode expose the following task-to-instruction route through the existing catalog/profile/compose owners. The library search additionally accepts approach selectors; the exact single-record library get contract under SR-11 remains unchanged.

Source selection has two explicit owners: the selected catalog directory owns catalog/instruction/effective-profile schemas and source records; missing selected schemas fail. Profile-aware search and composition always use the package's canonical methodology-profile.json and its vpmethodologyprofile.v1.schema.json as policy authority, including snapshot queries. This fixed policy input is not a fallback to missing snapshot configuration, and a snapshot cannot override it. Reproducible snapshot work binds both the selected data/schemas and the current canonical policy files.

The normal route is task interpretation, candidate search, vocabulary refinement when needed, and one final multi-ID text retrieval. vp-mode names the requested outcome, target, permitted actions, exclusions and required evidence before choosing terms or filters. Each intent is supported by the request, applicable requirements or observed artifacts. Canonical capability/pattern values come from the dictionary; directions/forms come from SR-92 definitions. Uncertain directions/forms are omitted rather than guessed. A PR's content may be engineering, design, product, business, research or operations; its name alone establishes none of those or any write authority. Existing effective-profile refresh and unresolved-choice rules remain mandatory. No lexical/tag-count score is represented as calibrated semantic confidence.

List-valued CLI options accept one occurrence with multiple values up to the next option, including --query pr review and --id A B A. Query words normalize to unique literal tokens; canonical list filters and requested IDs normalize duplicates at the CLI boundary while direct library validation remains unchanged. Existing comma-separated selector values remain accepted. Unknown flags, unsupported canonical values and missing option values fail explicitly. Query matching is ANY by default; --match all changes term matching only. Within a filter dimension values use OR; supplied dimensions use AND. Scalar catalog/profile paths, limits/offsets and axis/match selectors accept one value. A selected catalog remains fixed across the retrieval chain; missing snapshot configuration is not silently replaced by production data.

tags searches canonical tag names, declared aliases and descriptions and returns each dimension-qualified canonical tag once. Exact tag/alias matches precede tag-name token matches, which precede alias-token matches, which precede description-token matches. Within a tier, more matched tag-name tokens rank first; an earlier matched token in the tag name breaks the tie; remaining ties use deterministic dimension/tag order. Query pr does not match unrelated product by substring, and no unregistered abbreviation/synonym is silently invented. Dictionary-only lookup validates the catalog/vocabulary without reading every instruction body; it is discovery, not source activation. search returns each canonical instruction ID once across all matching tags/terms, ordered deterministically before explicit pagination. Search validates the effective profile itself, then excludes declared approach contradictions before candidate-specific profile negotiation. Inactive alternatives are excluded and needed-unresolved choices follow existing errors. Unprofiled search is discovery-only and says so on stderr. No-facet searches retain otherwise matching active unclassified v1.2 instructions. browse is a descriptive domain/form metadata view with the unclassified group and optional approach selectors; it does not accept --profile or resolve policy.

search, browse, get and compose accept repeatable --approach dimension=value. The vocabulary is fixed by SR-92; an unknown dimension or value and conflicting values for one dimension are errors, while identical repeats deduplicate. Selectors combine across dimensions with AND. explain accepts the same discovery selectors, catalog and optional profile as search, rejects pagination, and emits deterministic JSON with bindings, selectors and ID-ordered candidates. Each candidate reports instruction_id, source_sha256, body_sha256, included and dimensions with the requested value, assessment and decision. Bindings include the selected catalog and schemas, optional effective profile and schema, and canonical policy and schema SHA-256 values. Explain includes declared approach exclusions without negotiating them as active candidates; uncertainty remains visible. Input changes detected during evaluation fail with empty stdout. Search, explain and get are separate operations: their caller must keep the selected data and policy bytes fixed. Explain is metadata, never authority.

Normal tags/search/browse output consists only of two tab-separated fields, ID and description. Tag IDs include their capability/pattern dimension; instruction descriptions use existing summaries. CLI search lists matched module atoms by their retrievable ID. No separate title, tags, rank, revision, JSON wrapper or full body is emitted in candidate rows. Embedded field tabs/newlines are escaped. Multiple matching aliases/terms do not multiply a row; deduplication and module projection precede pagination. The first page has 10 rows for `search --for` and 20 for exact-selector search or tags. `--all` returns all rows and pagination diagnostics go to stderr. Different IDs are not merged by similar descriptions, source text, theme or donor. A shared theme is not an exclusive group; pairwise excludes are not transitively expanded into a group.

CLI get accepts all selected IDs in one --id list with the resolved --profile artifact and delegates final assembly to catalog.compose, treating those IDs as required. The existing library catalogGet remains a single-record inspection API. Before any success stdout, get validates the complete request/current source bindings/schema/status, resolves mandatory/transitive dependencies, checks the current profile and declared exclusions, and enforces the existing 20-instruction/64,000-UTF-8-body-byte limits. Each ID appears once in the final closure. A bad later ID, missing dependency, profile failure, exclusion or overflow rejects the entire response with nonzero exit, concise stderr and empty stdout. Required IDs cannot be silently dropped to force compatibility; no second assembler or partial bundle is permitted.

Successful get stdout is only instruction text in the compose owner's deterministic order with blank-line separation. Preserve source bodies without paraphrase or translation. Carry source applicability and artifact/output/verification obligations as instruction prose where those fields are not already present in body text; omitting frontmatter does not omit their obligations. Do not add an artificial ID banner, score, provenance dump or JSON envelope. Structured bundle data remains available to the owner and is the basis of the projection. Existing body-byte counters keep their meaning; renderer overhead does not silently redefine them or establish an additional limit. --json is not supported by these compact human-facing routes; existing diagnostic compose/evaluate and findings persistence retain their existing separate contracts.

Declared opposite rules are preserved under D12. A resolved policy group uses its active alternative through the current profile owner. Stale alternatives require the existing refresh route before a needed user choice is requested. A needed unresolved user-choice group cannot be decided by ranking or result order. Exclusion pairs outside profile groups still block a final closure containing both IDs; the error names the pair. Complementary rules within one theme remain eligible. Sequential role-specific bundles are allowed only where the task's established authority and global policy permit them; splitting work is not a way to bypass a conflict. CLI help and maintained skill/examples must describe actual list arity, output, source selection, deduplication and these failure paths together with implementation.

The reference implementation uses bounded literal/token/declared-alias lookup. BM25 metadata ranking is a separately evaluated candidate, not an implementation prerequisite, calibrated confidence or permission to remove mandatory instructions. It requires a source-bound matched retrieval trial before adoption. SR-73/D15 typed-resource boundaries and the frozen SR-92 facet trial remain unchanged; no new search service, runtime, dependency or persistent index is introduced by this clause.

- **SR-94.** Task-to-tag resolution is one package-owned module behind one interface, and the CLI is its adapter. Input: the loaded instructions, the literal terms of one intent, and the declared alias map. Output: a status (`resolved`, `weak`, `unresolved`), a confidence (`high`, `low`), at most three ranked candidates with their score and matched tokens, and, when resolved, one capability plus a pattern with its source (`query` when the pattern matched the terms, `default` when it is that capability's most frequent pattern). Confidence is a coverage and separation signal, not calibrated semantic confidence. Ranking, tokenization, stemming, inverse document frequency, alias handling and pattern fallback live behind that interface; the CLI parses flags, prints the resolution and never re-implements it. The same inputs produce the same output.

A sole exact pattern ID selects that pattern. A complete pattern phrase at the beginning of the normalized terms takes precedence over a capability covering fewer terms, unless the capability already defaults to that pattern. Explicit capability and pattern selectors restrict a CLI search without adding an inferred filter on the other axis.

- **SR-95.** A resolution that rests only on one generic action word, with no declared alias, is `weak`, not confident. The CLI still prints the candidate but appends `weak match`, the matched tokens and the nearest alternative tags; vp-mode treats that line as unresolved and searches a listed tag before composing a bundle. A resolved winner is low-confidence when a close runner-up covers a different specific term and the winner covers at most one specific term while leaving another query term uncovered. The CLI prints `ambiguous:` with the runner-up; vp-mode treats it as unresolved for composition. `--strict` makes a weak or low-confidence resolution exit 3 with empty stdout and diagnostics on stderr; the default remains exit 0. `pattern=... (default for capability)` marks a frequency default, not query evidence. When no capability or pattern matches at all, the CLI prints the nearest dictionary entries instead of only a query hint. A resolution needs a named noun or a declared alias to count as confident; the workarounds of guessing a tag or composing on a generic verb are not accepted.

Weak, ambiguous and unresolved diagnostics include up to three dictionary suggestions. A caller can search a relevant printed tag directly and use `tags --query` for additional vocabulary when needed.

- **SR-96.** Retrieval quality is a measured floor, not an opinion. A benchmark of recorded task phrases is part of the package suite and covers four outcomes: an intent that resolved before keeps its capability or pattern, a generic-verb phrase stays weak, an unmatchable phrase stays unresolved, and a split specific intent stays resolved but low-confidence. Every recorded intent is a case; a change may add cases or raise the floor, never lower it. Alias coverage, the number of distinct tags reachable through declared aliases, including non-ASCII aliases, is reported with the benchmark so the gap stays visible.

## 17. Source-bound variant families (D58)

- **SR-102.** `VPInstruction/v3` retains the v2 fields and requires a one-line compact-JSON `instruction_variants` scalar with at least two complete variants; top-level `applicability` is forbidden. Each variant carries its stable legacy `variant_id`, full title, summary, tags, conditions, artifact contract, compatibility, roles, products, provenance, status, revision and classification metadata, source `{donor, path, rowKey, rawSha256}`, `sourceLabel`, D56-shaped per-variant applicability under SR-82, and `contentSha256`. A collision-checked `family-` ID is disjoint from variant IDs; legacy IDs remain exact-lookup aliases. The LF-only family body contains exactly one `<!-- sbvf:variant:begin <id> -->` / `<!-- sbvf:variant:end <id> -->` section per variant in declared order, with no outside text; each hash covers the exact UTF-8 payload bytes without trimming or normalization. Family-level fields are explicit display/search projections and cannot replace variant metadata. Invalid IDs, metadata, sections, encoding or hashes fail closed. (D16, D56, D58; SR-92)
- **SR-103.** `VPCorpusMap/v3` preserves v2 row/cell hashes, locators and dispositions, requires `binding.variantId`, and uses the family ID in `binding.instructionId`. A binding to a non-family instruction keeps `instructionId` and `variantId` equal to the legacy instruction ID and is treated as a singleton; only a family member uses the family ID in `instructionId` and the legacy ID in `variantId`. Admitted family bindings and family variants have one-to-one coverage, with no duplicate binding; family bindings are whole-cell. `H2FidelityReceipt/v2` adds `variantId` and `variantBodySha256` while `instructionId` remains the variant ID; the body hash matches the bound variant's content hash or, for a singleton, the instruction body hash. Existing v1 receipts remain byte-identical and valid for their exact variant when the D56 whole-cell binding and D57 reviewer/evidence rules pass; v1 receipts are never regenerated, and v2 is for new admissions only. Mismatches fail closed. (D56, D57, D58; SR-111)
- **SR-104.** Search/browse return each family once and annotate variant matches; an exact variant ID selects only that variant, including in compose. Family auto-`get` requires structured applicability context and fails closed unless exactly one variant is applicable. Compose expands a family to all and only applicable variants and fails atomically for a required family with no applicable variant or any unresolved variant. Dependency, profile and exclusion closure runs on variant IDs. Each expanded variant counts separately toward SR-58's 20-instruction and 64,000 UTF-8-byte limits; no partial result is returned. (SR-58, SR-82, SR-92, D56, D58)
- **SR-105.** Family membership and migration require an owner-approved manifest; title, slug or embedding similarity never groups variants automatically, KEEP_ATOMIC remains a source-norm disposition, D56 `merged` is not used for near-duplicates, and SPLIT/held rows remain excluded from families; SPLIT singleton admission is governed by SR-111. Migration uses the existing SR-90 prepared-batch writer with exact before-images, CAS preflight, retained recovery evidence, reconciliation of partial/unknown effects, and a separately reviewed reverse batch; the catalog is written last. P0–P4 do not apply corpus changes, and any P5 corpus apply requires explicit owner approval. (SR-90, D16, D56, D58)

## 18. Donor source update tracking

- **SR-99.** A stored per-file baseline records the SHA-256 and byte length of every donor file that produced a canonical instruction, bound to the donor revision in `donors.yaml`. The baseline is generated explicitly and refuses a donor clone whose HEAD differs from the manifest pin; it includes only files with at least one instruction ID. A read-only check compares the baseline with the current donor clone and reports `current`, `pin-stale`, `stale`, `missing` or `unknown`, mapping every non-current file to its affected instruction IDs. A read-only triage compares the baseline revision with a fetched donor revision, reports added, modified, deleted and renamed files, gives every new Markdown file a candidate or rejected disposition with a reason, and lists affected instruction IDs for changed or deleted used files. The check and triage write only an explicitly requested report file, do not modify the corpus, and grant no source admission, fidelity, publication or Runtime authority.


- **SR-97.** A retrieval report is checked by its own receipt, not by the model's self-report. `scripts/check-retrieval.ts --catalog <path> --report <file|->` reads a JSON intent-to-ID map, from a file or stdin, and exits 0 only when every ID exists, no ID is reused across intents, no intent is empty, each intent resolves or declares the canonical capability/pattern it used, at least one selected ID carries that tag, and every ID appears in the intent's declared `rows` when that list is present; findings exit 1 and unreadable input exits 2. The receipt validates the map only; it does not establish that the underlying work, its permissions or its completion are correct.

## 19. Lossless instruction modules (D59)

- **SR-106.** An owner-approved non-CSV map-primary source group may be packaged as one or more module carriers. A module is one catalog entry whose `instruction_id` equals the module ID and the file basename; no `module_id` field is added. `VPInstructionModule/v1` requires `schema`, `instruction_id`, `title`, `summary`, `source`, `atom_ids`, `atom_count`, `atoms`, `carrier_sha256`, `carrier_bytes`, `revision` and `status`. A module contains 2–8 complete atom payloads from one group; a one-atom remainder stays an ordinary singleton atom file, and atoms shared by several groups are assigned once. Module IDs use a source slug and a deterministic `cNN` ordinal; atom IDs remain stable and collision-checked. The LF-only body contains exactly one `<!-- vpmodule:atom:begin <id> -->` / `<!-- vpmodule:atom:end <id> -->` section per declared atom in declared order, with no outside text; each section is the exact original atom file including its frontmatter and body. `file_sha256`, `content_sha256`, `file_bytes`, `body_bytes`, `carrier_sha256` and `carrier_bytes` bind the exact bytes. Malformed markers, IDs, counts, encoding or hashes fail closed. (D16, D59)

- **SR-107.** The catalog contains module carriers and singleton atom IDs. `check-corpus` distinguishes catalog carrier IDs (modules plus singleton and CSV entries) from atomic IDs (module members, singleton atoms and CSV atoms) and validates their union for collisions. Map coverage, tags, compatibility, profile references and fidelity checks remain atom-scoped: every map `instructionId` remains an atom ID, no `moduleId` is added, and fidelity receipts remain CSV-only and are never rewritten by module migration. Reports state catalog carriers and atomic records separately. A module ID is not a map binding or a new source unit. (D17, D56, D59)

- **SR-108.** Library search returns a module once and annotates matched atoms. CLI search projects only matched atom IDs and summaries before pagination. Exact atom lookup returns the original atom payload. `get(module-id)` fails with `CATALOG_MODULE_ATOM_REQUIRED`; naming a module in `required_ids` also fails. Compose expands a matched module only to its matched, active atoms and applies dependencies, applicability, exclusions and profile policy to atom IDs. Expanded atoms count toward the existing 20-instruction and 64,000-UTF-8-byte limits. Disabled or unresolved atoms do not silently enter a bundle; errors remain atomic and no partial bundle is returned. (SR-11, SR-12, SR-14, SR-58, SR-82, D59)

- **SR-109.** Module membership and migration require an owner-approved source-group selection and ordered module queue; title, slug or embedding similarity never groups atoms automatically. Migration uses the existing prepared CAS batch with exact atom payloads, bound before-images, catalog-last target order, retained recovery evidence, reconciliation of partial or unknown effects, and a separately reviewed reverse batch. Strict verification checks the batch's terminal catalog state; `--historical` may re-check an older batch without weakening the strict default, and still verifies the plan/review/apply bindings, per-module parity, old-atom absence, map and receipt hashes, and current-catalog module presence. (SR-90, D56, D58, D59)

- **SR-110.** A donor update that changes a packaged atom requires a new owner-approved prepared module migration; carriers are not edited in place outside the writer, and automatic regrouping is forbidden. The replacement carrier increments its revision and preserves its status, the atom ID, body provenance and atom-level map/receipt scope. Update verification binds the plan to the prepared manifest, review and receipt, validates the receipt schema/kind and exact plan/review refs, and fails closed on a synthetic or incomplete record. Donor-update tracking continues to bind the source file hash to affected atom IDs; packaging does not suppress staleness, source admission or fidelity gates. (SR-99, D17, D59)
- **SR-111.** A `SPLIT` CSV row may be admitted as separate instructions only through exact code-point subspan binding. A `VPCorpusMap/v3` binding cell may carry `subspans` of `{startCodePoint, endCodePoint, textSha256}`; the whole-cell `cellHash` and all row hashes remain unchanged. Spans are zero-based, end-exclusive Unicode code-point ranges, in bounds, strictly ordered and non-overlapping within one binding cell; each `textSha256` matches the exact UTF-8 substring. A column is bound whole-cell or by subspans, never both; the union across bindings may share a fragment, and its complement in the cell must be separator-only (after trimming: empty, exactly `and` or `or`, or only Unicode punctuation and whitespace), including leading and trailing text. A subspan binding requires `H2FidelityReceipt/v2` with the same subspans in the same order; v1 cannot carry them. For a singleton v2 receipt, `variantId` equals the instruction ID and `variantBodySha256` matches the instruction body hash. `VPCorpusMap/v2`, `H2FidelityReceipt/v1`, malformed or out-of-bounds spans, unbound normative text, mixed modes and receipt drift fail closed. Held rows remain deferred until the owner resolves applicability. (D56, D57, D58)
