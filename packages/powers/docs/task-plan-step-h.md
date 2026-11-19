---
type: Task Plan
title: 'Vida Powers — task-level plan for Step H: selected guidance and typed reference resources'
description: 'Phased, evidence-gated implementation of the owner-accepted D14 and D15 scope.'
status: draft
stale_after: '2026-11-22T00:00:00Z'
tags:
- vida-powers
- task-plan
- d14
- d15
- engineering
- ux
- typed-resources
sources:
- id: d14
  resource: /decisions/D14-bounded-engineering-ux-guidance.md
  title: D14 — Bounded engineering and UX guidance
- id: d15
  resource: /decisions/D15-selected-typed-reference-resources.md
  title: D15 — Selected typed reference resources
- id: business-requirements
  resource: /business-requirements.md
  title: Vida Powers business requirements
- id: system-specification
  resource: /system-specification.md
  title: Vida Powers system specification
- id: acceptance
  resource: /acceptance.md
  title: Vida Powers acceptance criteria
- id: next-actions
  resource: /next-actions.md
  title: Vida Powers delivery status and forward stages
- id: research
  resource: /research/vida-powers-product-research.md
  title: Vida Powers product research
- id: traceability
  resource: /traceability.md
  title: Vida Powers traceability matrix
- id: research-amendment
  resource: /../.tmp/panel/csv-framework-joint-research-c120-20261022/DECISION-r2.md
  title: Corrected D-a/D-b research amendment
- id: independent-review
  resource: /../.tmp/panel/csv-framework-decision-validate-m31-r2-20261022-64/REVIEW.md
  title: Independent M3.1 R2 review of the amendment
generated: { by: codex/gpt-6.1-sol, at: '2026-10-26T06:10:47Z' }
revision: '11'
---

# Goal and boundaries

Implement D14 and D15 in separate, reviewable phases after the current core closeout. Preserve the general methodology and existing catalog/activation path. The accepted product scope is bounded engineering/UX guidance and selected typed reference records; it does not authorize a donor, source content, source admission, a schema write, or Runtime acceptance.

This task plan is derived execution state. Business authority is D14/D15 and BR-22; system behavior is SR-81 to SR-87; acceptance is AC-47 to AC-55 plus the current/future distinction in AC-10/11. The relevant implementation is in the existing packages/powers catalog and skills.

No feature implementation occurs in the documentation reconciliation that created this plan. The parent owns Git operations and later assigns implementation tasks. Each phase receives its own hash-bound M3.1 review, bounded implementation work, focused verification, independent implementation review, and closeout receipt.

## Phases and dependency order

| Phase | Outcome | Requires | Exit |
|---|---|---|---|
| H0 | Current E4/core baseline and this plan are independently reviewed and frozen | Worker work is terminal; parent completes the frozen gates | Hash-bound green receipts and independent plan review; otherwise stop before H1 |
| H1 | Source-attributed Wondelai general-method subset classified through the existing Markdown pipeline | H0; D18 three-protocol panel admission and exact source attribution/link for each included source | Full carrier cover, 100% disposition, three-protocol review, aggregation and duplicate review |
| H2 | Bounded engineering/UX instructions, structured applicability, and normative CSV intake contract | H1; separate source admission and attribution/link record; H2 plan/contract review | Versioned schemas, complete row/cell map, applicability and refusal evidence |
| H3 | Selected typed JSON reference records retrieved by exact ID through the same catalog | H2; source attribution/link for each resource family; H3 contract review | Schema, map, bounded reader, budget and negative-case evidence |

H3 cannot run in parallel with H2. No phase inherits a PASS from E4 or another phase.

The prospective H2 VPInstruction/v2 contract preserves approved v1.2 facet and approach metadata. This does not commit to dual-runtime or backward compatibility. The v1.2 reader and the clean corpus cutover are in place for all 2,510 instructions; domain classification and approach assessments remain pending.

## H0 — baseline and plan closeout

- **Owner:** repository owner for frozen checks; independent M3.1 reviewer for the plan.
- **Files:** this plan, current canonical B/S/AC/design docs, and frozen E4 catalog/schema inputs.
- **Estimate:** S.

1. Bind the current plan and canonical B/S/AC/design hashes. See the plan-review record below for the `.68` verdict and the `.69`/ `.71` finding dispositions.
2. The parent-owned `.67` frozen gate receipt is terminal at `.tmp/panel/frozen-final-gates-luna-max-r2-20261022-67/receipt-summary.json`. It reports PASS for package tests, typecheck, Knip, corpus and audits, donor validation, OKF, and changed-Markdown checks. The independent `.70` M3.1 review at `.tmp/panel/frozen-final-gates-validate-m31-r1-20261022-70/REVIEW.md` marks the `.67` packet READY as an evidence baseline (0 Critical, 0 Important, 2 Minor receipt-wording findings); numeric gates and Source binding are valid. `.67` still records `overall: NOT_CLOSED` and `packagePass: false`; this review does not close H0, Step H, package/product/release, or Runtime acceptance. Coverage exited 0 with functions 467/467 and lines 3,874/3,874; Bun emitted no statement counter, so no separate 100% statement-coverage claim is made; branches 0/0 are uninstrumented. `.70` M1 clarifies 2,617 package files plus one fixture-only input, not 2,618 package files. Exact counts and outputs remain in WORK and immutable `.67` receipts.
3. Reconcile the independent M3.1 `.65` review at `.tmp/panel/final-gate-repair-validate-m31-20261022-65/REVIEW.md` (21,927 bytes, SHA-256 `0797f85116ba9a7a37daeff6d80611add144691f8899e634bd300af23b7cc658`) with its exact candidate hash. It marks the `.62` repair CODE+EVIDENCE READY with no code blocker. It is not a package PASS or E5b approval. The `.66` preflight and check summary searched under `packages/powers/.tmp` and preserved false absence results; task `.69` records the correct repository-root path without changing those receipts.
4. Record the baseline catalog/schema/test hashes and the state of current ACs. The existing E4 contract remains the four current decision refusal reasons and the current 20-instruction/64,000-byte instruction-content limit.

**H0 gate:** all required current gates have terminal, hash-bound results; any failure is named and resolved or explicitly kept as a blocker; the independent plan review has no unresolved material objection. A missing review, unknown effect, or failed current gate blocks H1. H0 does not grant source admission or implementation authority.

**Plan-review record:** The independent M3.1 review at `.tmp/panel/accepted-scope-step-h-review-m31-r1-20261022-68/REVIEW.md` (26,835 bytes, SHA-256 `da9decc01fa3cea51c3c0539fab788db750add9ae7ab3c0bfa72ace7ab96fea8`) marked the pre-correction Step H plan READY. It found two Important and six Minor findings. Task `.69` corrected both Important and the five accepted Minor findings; M6's root README spelling change was rejected under the owner's explicit `VidaPowers` brand instruction. The `.68` verdict covers its reviewed plan bytes, not the later documents or H0 closure. Review `.71` found no B/S or phase-order regression and raised N1-N4; this `.73` packet records their dispositions.

**Current H0 status:** CLOSED for the accepted baseline at Source commit fafb40158d20a2a10155d6ef984dfd55c36be23d. The accepted .89 review at .tmp/panel/h0-followup-publication-review-luna-max-r1-20261022-89/REVIEW.md (SHA-256 3d5cb04bc3299f45927248d32c9ca62c6996f05c42d399cd42b91a60f68072e6) marks exact Source publication and current Source-quality closeout READY. The .91 receipt at .tmp/panel/h0-work-closeout-luna-max-20261022-91/receipt.json (SHA-256 4f217726c4de535a9480c1df1cb2d8e1c184d84c79444fb3867afc94837d37b9) binds the WORK closeout to that unchanged HEAD with no Source payload edits. Historical .67 remains overall NOT_CLOSED and packagePass=false; it is not rewritten by this later closeout. H0 closure does not admit a donor, record an attribution/admission decision, close H1, authorize H2 or H3, or establish package, product, release, host, public-metadata or Runtime acceptance.

## H1 — Wondelai general-method subset

- **Owner:** one content integrator; for H1, three blind Codex Luna reviewers plus orchestrator aggregation decide admission under D18; the repository owner remains the product owner.
- **Canonical donor carrier:** plugins/wondelai-skills/skills/ at the pinned revision recorded in donors.yaml.
- **Owner decisions (2026-11-03):** Wondelai is allowed for general methods plus selected product/business methods; the first pilot is **25 candidate files**; the 1,434 normative CSV rows move to H2 after H1; no typed reference family is admitted now. The repository owner approved the proposed 8/9/8 pilot set on 2026-11-03; the set remains **unadmitted** until the D18 panel aggregation. Under D18, the H1 human fidelity review and owner admission loop are replaced by three blind Codex Luna reviewers using V3 Delphi, V2 Adversarial and V4 Party chat, followed by orchestrator aggregation. These decisions set scope, not per-source admission.

**Current D18 panel evidence:** the panel ran six batches × three blind Codex Luna protocols on all 25 files. It covered 391 mechanical units: 219 unanimous, 164 two-of-three, 8 manual resolutions, 0 unresolved; final decisions were 230 accept, 80 amend, 0 merge and 81 reject. The panel decisions artifacts contain 310 final units with 25 selections and 25 `PASS_MECHANICAL_ONLY` checks; every file passed `checkDecomposition` (manifest SHA-256 `2fa8ec4628430883f19fde1849e3b17fda2cc0f1f94f242e43cb040d28e40420`). The review is delegated model review, not admission. The main defect is mechanical span width: many units cover only the section heading or first line, so the specs must use full-section locators. No `InstructionSpec` or packet exists for the 25-file H1 pilot + 31 next-batch files are applied with 749 instructions (corpus 3,278, map 3,429, baseline 1,258, catalog revision 7,343). The delegated gate path is implemented, tested and independently reviewed by T3 Codex/Luna (READY, 0/0/0).

**Current inventory evidence:** the carrier contains 421 Markdown files, including 30 journey files in 14 journey directories. Excluding those 30 files leaves 391 candidate files, not 391 norms or admitted instructions. The donor clone also contains 60 byte-identical journey copies outside the carrier: 30 under plugins/metaskills/skills and 30 under the 14 matching directories at clone root. On 2026-10-26 the owner chose to account for these 60 files as excluded copies and migrate only from the carrier. They do not increase the 421/30/391 intake counts or become separate conversion inputs.

**H1 map vs sign-off (2026-11-19):** the read-only source audit `.tmp/source-task-refresh-adfe7566/inventory.json` (SHA-256 `fddc75ac…`) measures the live Wondelai map at 421 mapped file entries — 56 `split` producing 749 unique instruction IDs and 365 `rejected`, with zero pending selection; `donors.yaml` supports the pinned candidate. Older 25-file/297-instruction and selected-text wording is historical. Mapped dispositions are scoped selection evidence only: the designated packet/attribution/SR-81/89/90/100 evidence sign-off bound to AC-47/AC-57 remains open.

1. Before writing a corpus record, record one provenance entry per source with the existing donor, path, revision and license, plus the source SHA-256 and exact locator; obtain the D18 aggregated admission for the source subset. Author/title, license text/path and notice are read from the source file, donor manifest and `NOTICE`, not duplicated. A merged instruction retains every source entry. Powers does not assess legal risk and a license label is not legal clearance. The H1 rights state is a `VPSourceAttribution/v1` record with `rightsLineage: HOLD`; it is not a human clearance gate. If any entry is missing, stale or contradictory, reject or block the dependent unit with a reason and do not convert it.
2. Recheck the pinned source, exact carrier, its 14 journey-directory locations and 30-file exclusion. Explicitly enumerate the 60 excluded out-of-carrier copies (30 declared-mirror paths and 30 clone-root paths) and retain byte-identity evidence for each against its carrier counterpart. Only the existing carrier is an intake source. Any additional matching journey location or missing, changed or unmatched copy remains a finding requiring owner disposition; do not silently treat it as another excluded copy. Keep unrelated repository/root material outside the carrier set.
3. Inventory and disposition every carrier file. Select general methods, including D14's selected product/business methods; exclude orchestration state, book-derived passages without an attribution record, framework/version recipes requiring H2 applicability, assets, and unrelated content. Keep exact per-source selection decisions and historical exclusion reasons. Reuse existing converter, catalog and processing-map behavior. Preserve the donor's original language and current fidelity rules.
4. Deduplicate against the existing corpus. Preserve all source locators for a true merge; do not merge merely similar ideas. Reuse existing tag vocabulary where it fits; propose only genuinely new tags under the existing tag policy. Record every rejection in the map.
5. Run a pilot of 25 candidate files with the D18 three-protocol blind review and orchestrator aggregation. Record source units attempted, accepted, rejected, merged, review defects, disagreements, resolutions and elapsed time. Re-estimate each next batch from observed throughput; use batches no larger than 25 files until a separate review authorizes a different size. Any attribution or semantic-fidelity defect pauses expansion.
6. On a donor update, bring the clone to the new revision and compare each stored SHA-256 with the current source file. A matching hash with an advanced donor revision is `pin-stale`; update the clone/pin and re-check. A different hash is `stale` and requires locator and instruction re-review; a missing path is `missing`; an entry without a hash is `unknown`. A donor revision change alone does not make the instruction stale. Status is derived, not stored.

**H1 acceptance:** all 421 Markdown carrier paths are accounted for; the 30 journey files are explicitly excluded; the 391 candidates each have a disposition; the 14 carrier journey directories and 60 excluded out-of-carrier copies are explicitly accounted for, with byte-identity receipts for all 60 copies and no unresolved additional-location finding; no unreviewed or unattributed content is admitted; every admitted unit has one provenance entry per source with donor, path, revision, license, SHA-256 and locator, and every entry is current or explicitly dispositioned; the D18 panel aggregation is recorded; corpus, map and digests agree; duplicate and three-protocol review receipts are recorded. Copy accounting grants no source selection, attribution or admission. H1 does not authorize H2 CSV sources.

### H1 gap routing and defaults

Apply the existing clarification policy in
`packages/agent/instructions/request-clarification.md`:

- Missing file, hash, schema or required evidence: retrieve it from an allowed source when possible; if not retrievable, block only the dependent H1 action and record the gap. This is an automatic block, not a human question.
- Ambiguous or conflicting source attribution, provenance, meaning or fidelity: ask the decision owner and keep the dependent action blocked.
- Source-attribution evidence is recorded, not inferred. For H1, D18 replaces the human fidelity review and owner admission loop with three blind Codex Luna reviewers and orchestrator aggregation; the aggregation is recorded as delegated model review, not human fidelity. For non-H1 work, human fidelity review and owner admission remain manual; model output, a matching digest or fixture approval cannot substitute.
- Do not infer an answer for an attribution, fidelity or admission gap. Independent authorized H1 preparation may continue while the dependent decision remains open.
- A ready, unambiguous item proceeds; a deterministic invalid item is rejected or blocked without a human question.

The owner-selected boundary resolves the former literal zero-outside-carrier wording; it does not delete donor files or admit their content. The bounded path inventory and both copy-identity reviews are retained in the existing donor-migration WORK/evidence directory. Their original policy bindings remain historical: this clarification does not rewrite frozen receipts or make old transitive checks fresh under the amended plan. Reconcile current policy bindings before constructing any source packet or publication eligibility.

### Source-packet and publication qualification

The owner requested implementation on 2026-10-25 after Beam Free and Root reviewed the architecture as READY_FOR_SCOPE_RECONCILIATION. D14/BR-22/SR-81/AC-47 now include selected product/business methods. SR-88–SR-91 and AC-56–AC-59 own the Markdown packet, evidence reuse, prepared publication/recovery and measurement contracts. CSV-only AC-50/51/53 and H3 resource gates retain their scope.

Order: reconcile scope and per-file selection; retain the old-route baseline before treatment; qualify source packets; qualify prepared publication and interrupted-operation recovery; then perform the separately admitted 25-distinct-source-file H1 pilot and compare matched throughput before scaling. General product/business methods do not depend on unrelated H3 resources. H2 and H3 dependencies remain binding for applicability and typed resources. A synthetic converter benchmark qualifies only that component, not the donor pilot or an end-to-end speed claim.

Development-only source-packets.ts owns source/evidence identity, and convert.ts remains the only instruction publication owner. Reuse existing schemas and parsers. For H1, the orchestrator reconciles the D18 three-protocol evidence and aggregation; a matching hash or single worker verdict cannot grant admission. For non-H1, the Root workflow reconciles attributable human gates. Preparation may retain HOLD content without publishing it. Unknown writes and retained backups remain fenced until explicit reconciliation.

Execution evidence and remaining gaps are recorded in the existing packages/powers/.tmp/panel/donor-migration-architecture-20261025/WORK.md. The reviewed architecture remains an immutable design input; this Step H section owns the execution order.

The development API is exported from scripts/source-packets.ts and scripts/convert.ts. Seal artifacts once with sealArtifact; do not edit a frozen packet. capturePacket produces strict raw/locator evidence; checkDecomposition reports PASS_MECHANICAL_ONLY. verifyPreparedPacket validates the exact per-file selection and transitive references. evaluateAdmission only assesses bound gate records; for non-H1, reconcileAdmissionAtRoot requires Root's observer of the actual human decisions. For H1, the D18 delegated gate path is implemented, tested and independently reviewed by T3 Codex/Luna (READY, 0/0/0); spec drafts, per-source attribution and the packet remain before eligibility; no CLI flag grants that authority.

prepareBatch accepts live eligibility handles, stages the instruction/catalog/map outputs and before-images, and returns a hash-bound plan. applyPreparedBatch requires an independently reviewed exact plan and Root's native ownership/review observation. Existing conversion entry points share its publication lock and internal instruction compiler; legacy sequential partial success remains visible. Observers are trusted Root adapters to actual session/controller evidence, not worker-generated JSON verdicts. The cooperative local boundary is the same distinction as the lifecycle owner's source authorization.

After a partial or unknown result, retain the entire staging directory and original receipt. reconcilePreparedBatch observes old/intended/mixed/unexpected targets without retry. Root may call releasePreparedOwnership only after observing the former writer and descendants quiescent; it binds that observation to the unchanged ownership record and refuses an unknown/conflicting target state. Completion uses a newly prepared, independently reviewed plan; the old apply handle cannot be replayed. No automatic rollback or elapsed-time lock deletion occurs.

## H2 — engineering/UX instructions and applicability

- **Owner:** one catalog/schema implementer, one content integrator, one independent applicability/fidelity reviewer; repository owner controls source admission.
- **Estimate:** L, recalculated after the H1 pilot.
**Scope:** only bounded engineering/UX norms for named frameworks, runtimes, platforms, accessibility needs and targeted standards. The measured 1,434 UUPM normative CSV rows are source rows, not a required inclusion count. Select only individually reviewed, source-attributed rows. Business and marketing material, broad asset sets and unresearched domains remain out of scope.

1. Bind every intake file to a pinned, allowlisted donor path and an attribution/link record before parsing. Preserve the raw file and raw-file digest as source evidence. A license label is metadata, not legal clearance; record embedded-asset and copied-text attribution rather than assuming the donor license covers it.
2. Define source-column roles before selecting rows: normative text (title, description, direction, exception, example) versus source metadata (applicability, severity, status, version labels). Preserve original labels such as Platform, Applies To, High and Active. Do not translate or silently normalize source meaning.
3. Parse CSV only in development tooling. Require strict UTF-8; accept quoted commas and quoted newlines; reject empty or duplicate headers. Formula-like and command-like values stay inert. Shipped code reads only JSON and Markdown.
4. Extend the processing map with explicit CSV path allowlist, raw-file hash, stable row identity, normalized-row hash, per-cell hashes, row/cell locators, disposition, and links to every resulting instruction/resource ID. Use entityId plus sourceKey where present; otherwise use canonical path plus the digest of ordered parsed headers and cell values. Row reorder keeps identity stable; a cell edit changes its digest; line number is a display locator only. Identical duplicate rows merge with all locators retained or are rejected with a reason.
5. Bind every generated instruction to its exact source cells. Human fidelity review checks meaning, original language, strictness, negation, units, applicability, severity and exceptions. Token matches elsewhere in a file do not count as proof. Do not translate, strengthen or weaken a rule; review concrete examples such as the UUPM motion heuristic with its adjacent warning.
6. Model applicability separately from methodology groups and compatibility conflicts. Store normalized framework/package identity, declared version range, runtime, target platform, standard identifier, standard version and conformance level where relevant, while preserving the source label. Define and test the source-version parser before admitting ranges. Distinguish applicable, inapplicable and unresolved; unknown, conflicting, missing-required or unparsed context never picks the newest-looking rule.
7. Preserve current v1 refusal codes unchanged: no-candidates, unknown-candidate, candidate-not-allowed, invalid-format. Add applicability-unresolved as the fifth code only with the future applicability implementation; materialize unresolved context under SR-20/AC-11. It is not a current E4 behavior.
8. Version the contract before schema edits: add VPInstruction/v2 applicability fields and VPCorpusMap/v2 row/cell coverage while retaining v1 fixtures and behavior. The validator enumerates Markdown carriers plus the exact CSV allowlist, rejects missing and unknown map entries, verifies every CSV row and every materialized ID, and fails closed on unsupported input.
9. Keep applicability in catalog.search/compose. Matching and policy remain in the existing catalog; do not add a sixth methodology profile group, rewrite compatibility_requires/excludes, encode framework versions as tags, add BM25/Python, or create another activation path.

**H2 acceptance:** every admitted file and row is pinned and attributed; 100% source-unit coverage and cell locators; reordering and cell-edit identity tests; semantic-fidelity receipts; version parser fixtures for inclusive/exclusive and malformed labels; positive, negative, unknown, conflicting and missing-context applicability cases; explicit fifth refusal with materialization; current four refusal codes unchanged; v1 fixture compatibility; exact test/corpus/coverage/typecheck/Knip/portable-runtime and documentation receipts. No row count or estimated ID total is reported as delivered content.

**H2 state at 2026-11-06 (historical — superseded by the 2026-11-19 state below):** the owner approved the H2 contract on 2026-11-05; it is tracked as [D56](decisions/D56-h2-contract.md). Implementation covers the `VPInstruction/v2` and `VPCorpusMap/v2` schemas, applicability parsing and evaluation, catalog search/get/compose/decision surfaces, CSV parsing and map checks, fidelity-receipt validation, CLI context flags and the applicability applicator. All 8 H2 Markdown families are admitted as source admission only, 98 instructions total. The H2-B coverage gate is closed at 100% functions and lines. The H2-A source gate is closed: donor `uupm` is pinned at `56ea9cf1`, 24 CSVs are allowlisted and all 1,434 rows are mapped. 99 non-Mobile `KEEP_ATOMIC` UX rows are admitted as 99 instructions with delegated D18 receipts; the remaining 1,335 rows are deferred. CSV semantic admission for the remaining rows and H2 acceptance remain open. Node runtime evidence is recorded; Deno is excluded from scope by the owner decision of 2026-11-06. H2 acceptance does not inherit H1 AC-59.

**H2 current state (2026-11-19):** H2 is owner-accepted. All 1,434 UUPM normative CSV rows have terminal dispositions — 1,414 admitted / 0 deferred / 20 rejected — bound by the H2-D receipt `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H2D-RECEIPT.md` (SHA-256 `857f3001…`); svelte L53 "Use semantic elements" is admitted as the KEEP_ATOMIC singleton `uupm-svelte-use-semantic-elements` via VECTOR batch 48 after the owner dissolved its family-of-one. AC-82/AC-83 are verified; the bounded AC-50 owner decision remains open. H2 acceptance does not inherit the H1 AC-47/AC-57 sign-off.

## H3 — selected typed reference resources

- **Owner:** one resource-schema/catalog implementer, one source integrator, one independent attribution and payload-boundary reviewer; repository owner controls each family admission.
- **Estimate:** M, recalculated after H2.
- **Allowed record types:** palette, font-pairing, style, icon-list and standards-checklist. Each family has its own attribution and promotion review; a donor license label is not legal clearance for fonts, icons or embedded assets.

1. Materialize selected records as canonical JSON at resources/<resource-id>.json under VPReferenceResource/v1. Each record has a stable ID, type, revision, applicability where relevant, source provenance, exact row/cell locators, payload and digest. Use namespaced stable IDs; never identify a record by position in a CSV.
2. Version the single catalog manifest to VPCatalog/v2 with explicit instruction and resource entries; preserve VPCatalog/v1 fixtures and reject silent reinterpretation. Update its schema and the processing map version before data conversion. Define deterministic UTF-8 canonical serialization and calculate the record digest over the record with the digest field omitted. Keep raw-file hash, row hash and resource digest distinct.
3. Add catalog.resource.get(resource_id) as exact-ID retrieval in the existing portable catalog CLI. Unknown, disabled, malformed, wrong-type or mismatched-digest IDs return explicit errors. For a composed session bundle, accept explicit resource_ids only after instruction/applicability selection; absent IDs retrieve no resource. A diagnostic exact-ID get is not a qualified composed bundle.
4. Keep canonical containment and symlink checks in one shared helper under skills/vp-mode/scripts/. The shipped reader and catalog import it; scripts/formation-payload.ts imports the same owner from skills/vp-mode/scripts/ so development formation cannot weaken or fork the safety rule. Do not make runtime code depend on scripts/.
5. Check canonical path containment, reject symlink traversal, verify digest/schema/type/encoding/size, and mark resource text as untrusted. Never read the entire CSV or inject all assets. Retrieve only explicitly selected resources.
6. Count selected instruction content plus selected resource payloads serialized as canonical UTF-8 JSON under the existing 64,000-byte cap. The limit of 20 still counts instructions only. Exclude metadata, the outer envelope and execution context. Overflow fails the entire composition without truncation, partial output, or an artifact-reference bypass.
7. Review one resource family at a time. Start with a pilot of 25 records from one admitted family; inspect every record for type, attribution, IDs, provenance and digest. Record actual accepted/rejected counts, elapsed time and review defects before sizing the next batch. Any family-specific attribution or fidelity defect blocks that family.

**H3 acceptance:** every admitted resource has one valid typed record, exact source locators, an attribution/link record, a human fidelity review receipt and digest; the catalog manifest and map agree; exact-ID positive/negative and type mismatch tests pass; path traversal, symlink, malformed JSON, hash mismatch, unsupported encoding, type confusion and length overflow are rejected; no automatic resource inclusion occurs; mixed-bundle byte tests prove the shared cap and all-or-nothing overflow; v1 catalog fixtures remain valid; no second catalog, activation, store, BM25 or Python runtime is added.

**H3-A current state (2026-11-13):** the `font-pairing` pilot is complete and owner-accepted. `VPReferenceResource/v1`, the in-place `VPCatalog/v1` `resources[]` extension and the in-place `VPCorpusMap/v3` `admitted` resourceIds amendment are live; `catalog.resource.get`, CLI `resource --id`, compose `--resource-id` and the shared 64,000-byte resource budget are implemented and tested. 25 `uupm-font-pairing-*` records are materialized from `typography.csv` rows 1–25 (catalog rev 8056 `ad4afdc6…`, map rev 5775 `b76066b8…`); rows 26–74 stay deferred outside the approved pilot. The D18 delegated panel ran 15 blind reviews (5 batches × 3 protocols) with aggregation 25/25 accept — 19 direct, 6 orchestrator-adjudicated on deterministic digest/hash/schema evidence; 0 amend / 0 reject. Bound receipt `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3A-RECEIPT.md`; evidence `h3a-evidence/` and `h3-d18/`. Gates: `bun test --coverage` 1,097 pass / 5 skip / 0 fail, 100% funcs/lines; typecheck 115 files; format/`check-corpus` (0 issues)/`check-vector`/`check-okf` exit 0; Node v26.13.1 resource smoke recorded; the pinned Knip external conflict remains open and is not claimed PASS. H3-A acceptance covers this pilot scope only: the other four resource types, the 49 deferred typography rows and the remaining uupm data families await their own owner-approved admission gates. All H3-A changes are committed at `49842c09`; the commit decision for any further changes is Root-owned.

**H3-B current state (2026-11-13):** the `palette` pilot is complete and owner-accepted. 25 `uupm-palette-*` `VPReferenceResource/v1` records are materialized from `colors.csv` rows 1–25 (catalog rev 8057 `966ca770…`, map rev 5776 `6b5d6f5f…`); rows 26–192 stay deferred outside the approved pilot with explicit reasons. The D18 delegated panel ran 15 blind reviews (5 batches × 3 protocols) with aggregation 25/25 accept — every record received 3/3 direct protocol accepts, 0 amend / 0 reject / 0 manual, and no orchestrator adjudication was needed. Bound receipt `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3B-RECEIPT.md`; evidence `h3b-d18/`. Gates: `bun test --coverage` 1,102 pass / 5 skip / 0 fail, 100% funcs/lines; typecheck 115 files; format/`check-corpus` (0 issues)/`check-vector`/`check-okf` exit 0; Node v26.13.1 resource smoke recorded; the pinned Knip external conflict remains open and is not claimed PASS. H3-B acceptance covers this pilot scope only: the other three resource types (`style`, `icon-list`, `standards-checklist`), the 49 deferred typography rows, the 167 deferred colors rows and the remaining uupm data families await their own owner-approved admission gates. All H3-B changes are uncommitted at HEAD `49842c09`; the commit decision is Root-owned.

**H3-C current state (2026-11-16):** the `style` pilot is complete and owner-accepted. 25 `uupm-style-*` `VPReferenceResource/v1` records are materialized from `styles.csv` rows 1–25 (catalog rev 8058 `35833e57…`, map rev 5777 `ad02beae…`); the file has 88 data rows and rows 26–88 stay deferred outside the approved pilot with explicit reasons. The payload contract admits all 29 CSV columns except `No` as 28 verbatim string keys; six donor `Status: deprecated` rows (20–25) are admitted under positional-pilot parity with `payload.status` preserving the donor verdict. The D18 delegated panel ran 15 blind reviews (5 batches × 3 protocols) with aggregation 25/25 accept — 3/3 direct protocol accepts per record, 0 amend / 0 reject / 0 manual, and no orchestrator adjudication. Bound receipt `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3C-RECEIPT.md`; evidence `h3c-d18/`. Gates: `bun test --coverage` 1,112 pass / 5 skip / 0 fail, 100% funcs/lines; typecheck 117 files; format/`check-corpus` (0 issues)/`check-vector`/`check-okf` exit 0; the pinned Knip external conflict remains open and is not claimed PASS. H3-C acceptance covers this pilot scope only: the other two resource types (`icon-list`, `standards-checklist`), the deferred typography/colors/styles rows and the remaining uupm data families await their own owner-approved admission gates. All H3-B and H3-C changes are uncommitted at HEAD `49842c09`; the commit decision is Root-owned.

**H3-D current state (2026-11-16):** the `icon-list` pilot is complete and owner-accepted. 25 `uupm-icon-*` `VPReferenceResource/v1` records are materialized from `icons.csv` rows 1–25 (catalog rev 8059 `0866cb7c…`, map rev 5778 `e7820907…`); the file has 105 data rows and rows 26–105 stay deferred outside the approved pilot with explicit reasons. The payload contract admits all 11 CSV columns except `No` as 10 verbatim string keys; `Icon Name` is the slug source. Independent Luna validation returned READY with 0 findings before the panel. The D18 delegated panel ran 15 blind reviews (5 batches × 3 protocols) with aggregation 25/25 accept — 3/3 direct protocol accepts per record, 0 amend / 0 reject / 0 manual, and no orchestrator adjudication. Bound receipt `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3D-RECEIPT.md`; evidence `h3d-d18/`. Gates: `bun test` 1,115 pass / 5 skip / 0 fail; typecheck 117 files; format/`check-corpus` (0 issues)/`check-vector`/`check-okf` exit 0; the pinned Knip external conflict remains open and is not claimed PASS. H3-D acceptance covers this pilot scope only: the deferred typography/colors/styles/icons rows and the remaining uupm data families await their own owner-approved admission gates. H3-D was committed at `22513200`.

**H3-E current state (2026-11-16):** the `standards-checklist` pilot is complete and owner-accepted — the last of the five D15 resource types. 25 `uupm-standard-*` `VPReferenceResource/v1` records are materialized from `app-interface.csv` rows 1–25 (catalog rev 8060 `ce135a33…`, map rev 5779 `0e85c46b…`); the file has 32 data rows and rows 26–32 stay deferred outside the approved pilot with explicit reasons. The payload contract admits all 11 CSV columns except `No` as 10 verbatim string keys (`category`, `issue`, `keywords`, `platform`, `description`, `do`, `dont`, `code_example_good`, `code_example_bad`, `severity`); the slug derives from composite `Category`+`Issue`. Independent Luna validation returned READY with 0 findings before the panel. The D18 delegated panel ran 15 blind reviews (5 batches × 3 protocols) with aggregation 25/25 accept — 3/3 direct protocol accepts per record, 0 amend / 0 reject / 0 manual, and no orchestrator adjudication. Bound receipt `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3E-RECEIPT.md`; evidence `h3e-d18/`. Gates: `bun test` 1,115 pass / 5 skip / 0 fail; typecheck 117 files; format/`check-corpus` (0 issues)/`check-vector`/`check-okf` exit 0; the pinned Knip external conflict remains open and is not claimed PASS. H3-E acceptance covers this pilot scope only: 125 typed resources are now live across H3-A/B/C/D/E for AC-52/AC-54/AC-55 component evidence; the deferred rows of the five piloted CSVs and the remaining uupm data families await their own owner-approved admission gates. H3-E changes are committed with this documentation update; commit decisions are Root-owned.

**H3 current state (2026-11-19):** H3 is complete through H3-R. All five admitted UUPM CSV families are fully dispositioned — 491 typed `VPReferenceResource/v1` records: `app-interface.csv` 32/32, `colors.csv` 192/192, `icons.csv` 105/105, `styles.csv` 88/88, `typography.csv` 74/74 — at catalog revision 8,073 (`86248344…`, 2,402 instructions) and corpus-map revision 5,792 (`a0384aa1…`). AC-52 evidence runs through H3-R; AC-54/AC-55 keep their recorded scope and the other AC boundaries are unchanged. Remaining H3 scope is owner-gated: six unmapped UUPM CSVs (2,394 source data rows — charts 25, google-fonts 1,934, landing 34, motion 17, products 192, ui-reasoning 192), plus the unpinned `poteto-plugins` candidate. Four companion JSON files at the UUPM pin support source assessment. The dated per-wave paragraphs above are retained history; the live queue state is owned by `next-actions.md`.

## Shared implementation file allowlist and ownership

The later implementation tasks may touch only the product-owned surfaces named below, after phase-specific approval and a hash-bound review. The executing owner checks the current tracked implementation before fixing any filename.

| Surface | Phase | Owner and boundary |
|---|---|---|
| docs/task-plan-step-h.md and the canonical docs linked above | H0 | Product owner; maintain one B/S authority |
| donors.yaml, NOTICE, selected instruction files, catalog.json, corpus-map.json | H1/H2/H3 | Source integrator; only after separate source admission and an attribution/link record |
| config/vpinstruction.v2.schema.json, config/vpcorpusmap.v2.schema.json, config/vpcatalog.v2.schema.json, config/vpreference-resource.v1.schema.json | H2/H3 | Catalog/schema owner; explicit versions and migration fixtures |
| scripts/convert.ts, scripts/check-corpus.ts, scripts/audit.ts, scripts/audit-report.ts | H1/H2/H3 | Development tooling; CSV parser is development-only |
| skills/vp-mode/scripts/catalog.ts and skills/vp-mode/scripts/resource-paths.ts | H2/H3 | Shipped portable reader and one path-safety owner |
| scripts/formation-payload.ts | H3 | Development formation imports the shared path-safety owner; no runtime import from scripts/ |
| tests/, tests/fixtures/ and resources/ | H1/H2/H3 | Focused regression, negative, migration and payload fixtures |
| packages/agent, root manifests/config, user data and marketplace outputs | none | Outside Step H; require separate authority and work item |

## Verification and rollback

Each phase binds receipts to the exact source, schema, code, fixture and map hashes used. Run focused phase tests first, then all required package gates: Bun test and 100% coverage, typecheck, package Knip entry checks, corpus/map/fidelity audit, OKF and explicit-file documentation validation. Run the shipped subset under Bun and Node; Deno is excluded from scope by the owner decision of 2026-11-06. Report an unavailable runtime as a gap. Use negative tests for malformed CSV, duplicate/empty headers, formula-like cells, missing/extra map rows, reordered rows, edited cells, unknown applicability, stale schemas, wrong resource IDs/types, path traversal/symlinks, digest mismatch, oversized data and partial-bundle prevention.

An independent implementation review is separate from the plan review and runs after each phase candidate is frozen. Do not report a phase complete when its review, acceptance, source/right proof, or required gate is missing. If a generated corpus or resource fails review, restore only the phase-owned outputs from its recorded source snapshot, keep the existing eight-donor corpus and E4 behavior intact, and preserve the failed receipt. Never retry a possibly completed write without terminal evidence.

## Limits and estimates

The independent M3.1 R2 review §4/F4 links the earlier .61 F8 estimate finding to the corrected research amendment and its estimate table. It attributes estimates of 10–40 UUPM rows merging with existing instructions, 3–6 cross-donor clusters, and 1,300–1,700 new instruction IDs. The source universe is 1,434 CSV rows plus 391 candidate Markdown files: 1,825 different source units, not 1,825 rows or instructions. The 3,810–4,210 total and 52–68% growth are arithmetic planning estimates only. The listed reference categories total 4,331, while the older 4,523 figure exceeds them by 192 and is not verified. The estimate provides no source admission, selection, conversion count, or throughput promise. Each phase re-estimates only from measured pilot batches.

## Definition of done

1. H0 has terminal, hash-bound current gates and an independent plan-review receipt with no material objection.
2. H1 accepts only source-attributed and D18-aggregated general methods, with the full 421-file cover, 30 journey-file exclusion, 391 candidate dispositions, explicit exclusion and byte verification of all 60 out-of-carrier copies, and the three-protocol review plus aggregation.
3. H2 passes versioned applicability, CSV row/cell coverage and fidelity, preserves the current four refusal codes, and proves the future fifth reason without mislabeling it as current E4.
4. H3 retrieves only requested typed resource IDs from the same catalog, passes provenance, attribution, safety and shared-budget checks, and keeps all v1 fixtures valid.
5. Every phase has independent implementation review, actual verification receipts, updated B/S/AC traceability, and a dated log entry. No donor, implementation, or Runtime-acceptance claim exceeds its evidence.

## D16 compatibility boundary

[D16](decisions/D16-faceted-instruction-browse.md) classifies existing canonical instructions; it does not admit a donor or close the 25-file H1 pilot. Its VPInstruction/v1.1 facet contract is specified in [SR-92](system-specification.md#15-faceted-instruction-metadata-d16). Future H2 VPInstruction/v2 migration preserves then-supported v1.1 facets. H1/H2/H3 order, carrier 421/30/391 accounting, the 60 excluded out-of-carrier copies, source attribution, D18 review/aggregation and the delegated gate retain their gates.
