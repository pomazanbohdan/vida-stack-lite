# Directory Update Log

## 2026-12-11

* **vp-mode retrieval refinement (owner review, Sonnet xhigh validation):**
  `SKILL.md` now requires a facet-derived intent table for multi-facet goals
  (ranked overflow facets become gaps; the receipt intents are the table's
  durable form), a false-friend guard (check the resolved tag's dictionary
  description against the facet; `--strict` catches only weak/ambiguous), an
  exhaustion-based saturation stop with a writer-asserted `stopReason`, the
  explicit carrier rule (carriers are never selectable; only `matched` member
  atoms are recorded in report rows/ids), and receipt embedding (report JSON
  verbatim plus catalog/profile SHA-256 in the same artifact).
  `references/examples.md` gained worked code-audit and Ukrainian-diagnostics
  intent tables (per-facet `tags --query`; uncovered facets are recorded as
  gaps, never filled from a neighbouring capability); `references/bundle.md`
  duplicates were reduced to pointers. `check-retrieval.ts` now rejects module
  carrier IDs in `ids` (`RETRIEVAL_CARRIER_ID`; previously accepted), AC-73
  updated. Catalog revision 8080 adds cache aliases
  (`cache-eviction`/`cache-expiry`/`cache-invalidation`/`cache-staleness` →
  `cache-design`) with benchmark cases; the `--all` help text now says 20.
  SR-93 documents the `members:` carrier annotation. Dropped after validation:
  `search --json`, extra search-row fields, carrier row expansion, new tags and
  a pre-`get` byte budget. Corpus gaps recorded instead of new tags:
  thread-safety, defensive-copy and decimal-rounding have no dedicated
  instructions. Evidence: targeted suites 128 + 133 pass, typecheck 119 files,
  `check-corpus` 0 issues / 2,402 instructions, `check-vector` 52 batches.
  OKF/docs keep one pre-existing unresolved archive link in `acceptance.md`.

## 2026-11-25

* **D19 H1 one-off decision gate.** Source admission verifies a Root-observed
  one-off answer for one selected H1 pilot unit, the three protocol reports,
  the adjudication, and the selected-unit rule spans on the bound source
  lines. Preparation and pre-publication revalidate the decision. See
  [D19](decisions/D19-algorithm-delegation-for-human-loops.md#first-h1-decision-gate).

## 2026-11-19

* **D-S8-4 owner deferral.** The owner chose “Відкласти живі сесії й
  другий хост”. Live OpenCode, Pi and Codex session checks and
  second-host/OS evidence are deferred. The dated portable, OpenCode,
  Pi and Codex-local install-target/CLI receipts on one Windows host
  retain their original scope. Native decision
  `.tmp/d-s8-4-owner-deferral/owner-decision.json` SHA-256 `4641194a…`.
  A new owner scope decision is required to resume.

* **D-S8-5 frozen package verification closed** on commit `8a4947a7`.
  The formal receipt `.tmp/d-s8-5-frozen-8a4947a7/final-documentation/receipt.json`
  (SHA-256 `352ec1c4…`) binds the 491-resource catalog, strict
  pinned Knip, 1,152 pass / 5 skip / 0 fail, 100% line and function
  coverage and 9,400 checked outputs for the six approved D-S8-1
  targets. Typecheck, format, corpus/vector, OKF, doc links and diff
  checks passed. The replay bound the original ownership ledger and two
  historical documentation artifacts by hash. Explicit Git binding and
  rehashing all 5,512 files confirmed the isolated snapshot
  (`worktree-recheck.json` SHA-256 `fcf702ca…`). D-S8-3 publication,
  D-S8-4 live host evidence and Runtime acceptance remain separate.

* **H3-R palette wave-6 apply + docs-only closeout (apply
  evidence; docs only beyond the 19 data paths):**
  `docs/next-actions.md` revision 63 and
  `docs/acceptance.md` revision 34 record the validated state on
  top of the earlier 2026-11-18 entries; the H3-Q commit
  `7ea0f900` (`powers: apply the approved H3-Q palette
  selection`) is now recorded. H3-R `colors.csv` rows 176–192
  (CSV data rows; physical lines 177–193) was owner-approved via
  the native user approval
  (`packages/powers/.tmp/h3r-r17-apply-evidence/owner-approval.json`
  SHA-256 `4d3a851e…`, captured before the write; distinct named
  records sharing equal color tuples retained per approval),
  applied once via
  `materialize-resources.ts --family palette --remainder --limit
  17 --stage .tmp/h3r-palette-wave-6-r17 --apply` — no code
  changes: live catalog rev 8,073 (`86248344…`, 491 typed
  resources) / map rev 5,792 (`a0384aa1…`), `colors.csv` 192
  admitted / 0 deferred — fully dispositioned. D18 r17
  aggregation `1022c7b9…` 51/51 accept across 4 shards × 3
  protocols (five within-wave and seven cross-wave equal-tuple
  observations kept as distinct records). Apply result
  `packages/powers/.tmp/h3r-r17-apply-evidence/result.json`
  SHA-256 `052badd4…` binds approval, aggregate, live
  envelope/file hashes, dispositions and scope; preflight
  `PREFLIGHT_OK` and post-verify `POSTVERIFY_OK` recorded;
  exactly 19 Powers data paths changed (catalog, map, 17
  resources; allowlist unchanged `1a437313…`); 22 paths total
  with the three reconciled docs. The final wave closes
  `colors.csv`. AC-52 keeps `verified (component)` at 491 records /
  catalog rev 8073; AC-54/AC-55 stay H3-A–H3-N; all other AC
  statuses unchanged. The frozen H3-R package receipt
  `.tmp/h3r-package-closeout/receipt.json` (`320261b0…`) records
  1,152 tests passed, 5 skipped, 0 failed, with 100% line and
  function coverage. Typecheck, manifest build/check (9,400
  outputs), corpus, vector, OKF, doc links and diff checks passed.
  Runtime acceptance remains a separate gate.

* **H3-Q palette wave-5 apply + docs-only closeout (apply
  evidence; docs only beyond the 27 data paths):**
  `docs/next-actions.md` revision 62 and
  `docs/acceptance.md` revision 33 record the validated state on
  top of the earlier 2026-11-18 entries. H3-Q `colors.csv` rows
  151–175 (CSV data rows; physical lines 152–176) was
  owner-approved by the native user selection "Затвердити й
  застосувати всі 25" captured before the write
  (`packages/powers/.tmp/h3q-r25-apply-evidence/owner-approval.json`
  SHA-256 `1db2ad23…`), applied once via
  `materialize-resources.ts --family palette --remainder --limit
  25 --stage .tmp/h3q-palette-wave-5-r25 --apply` — no code
  changes: live catalog rev 8,072 (`443c8a91…`, 474 typed
  resources) / map rev 5,791 (`cc7c013a…`), `colors.csv` 175
  admitted / 17 deferred. D18 r25 aggregation `ad27bcd9…`
  75/75 accept; `uupm-palette-public-transit-guide`,
  `uupm-palette-api-developer-portal` and
  `uupm-palette-forum-discussion-board` repeat earlier color
  tuples across waves with distinct names/notes/locators/IDs
  preserved per owner approval. Apply result
  `packages/powers/.tmp/h3q-r25-apply-evidence/result.json`
  SHA-256 `0db4439d…` binds approval, aggregate, live
  envelope/file hashes, dispositions and scope; preflight
  `PREFLIGHT_OK` and post-verify `POSTVERIFY_OK` recorded;
  exactly 27 Powers data paths changed (catalog, map, 25
  resources; allowlist unchanged `1a437313…`). Prior H3-P is
  committed at `d76511b7`; rows 176–192 (H3-R, 17) await
  separate owner approval. AC-52 keeps `verified (component)`
  at 474 records / catalog rev 8072; AC-54/AC-55 stay
  H3-A–H3-N; all other AC statuses unchanged. No package
  suite, coverage, commit, manifest-build or Runtime claim;
  scoped corpus/vector/OKF/doc-link and diff checks only.

* **Docs-only closeout — H3-P palette wave-4 apply (docs only; no
  approval):** `docs/next-actions.md` revision 61 and
  `docs/acceptance.md` revision 32 record the validated state on top
  of the earlier 2026-11-18 entries. H3-P `colors.csv` rows 126–150
  (CSV data rows; physical lines 127–151) was owner-approved by the
  native user selection "Затвердити й застосувати всі 25"
  (`packages/powers/.tmp/h3p-r25-apply-evidence/owner-approval.json`
  SHA-256 `2f01bcdb…`, supplied by Root after the apply), applied as
  25 `uupm-palette-*` records — no code changes: live catalog rev
  8,071 (`b608dd37…`, 449 typed resources) / map rev 5,790
  (`dda05bcc…`), `colors.csv` 150 admitted / 42 deferred. D18
  aggregation `169f8ac6…` 75/75 accept;
  `uupm-palette-local-events-discovery` and
  `uupm-palette-study-together-virtual-coworking` repeat earlier
  color tuples across waves with distinct names/notes/locators/IDs
  preserved. The delegate reached its output-token limit after the
  actual write; Root reconciled the live effect as
  `result-reconciled.json` SHA-256 `2c859d29…` (all 25 exact
  payloads, no repeat apply). Exact-ID smoke 25/25 plus negative
  exit 1 (`exact-id-smoke.json`); Pi verified actual
  data/27 paths/corpus/vector. Rows 151–175 (H3-Q) and 176–192
  (H3-R) stay separately owner-gated. AC-52 keeps
  `verified (component)` at 449 records / catalog rev 8071;
  AC-54/AC-55 stay H3-A–H3-N; all other AC statuses unchanged.
  The dated H3-O 424-record and H3-N/r2 399-typed-resource/full-suite
  facts remain prior snapshots — no new full-suite, commit or
  Runtime claim. No code, catalog, map, staged data, manifest,
  suite, commit or Runtime change; scoped doc-link, OKF and diff
  checks only.

* **Docs-only closeout — H3-O palette wave-3 apply (docs only; no
  approval):** `docs/next-actions.md` revision 60 and
  `docs/acceptance.md` revision 31 record the validated state on top
  of the earlier 2026-11-18 entries. H3-O `colors.csv` rows 101–125
  (CSV data rows; physical lines 102–126) was owner-approved
  ("Затвердити й застосувати всі 25"), applied as 25
  `uupm-palette-*` records via `--remainder --limit 25` — no code
  changes: live catalog rev 8,070 (`c2d13dee…`, 424 typed
  resources) / map rev 5,789 (`8b0be535…`), `colors.csv` 125
  admitted / 67 deferred; apply result
  `packages/powers/.tmp/h3o-r25-apply-evidence/result.json`
  SHA-256 `1b9995a2…`, D18 r25 aggregation `fbb0a2c4…` (73 accept /
  2 v4-manual on the identical 16-color tuple shared by
  `uupm-palette-crm-client-management` data row 101/physical line
  102 and `uupm-palette-calendar-scheduling-app` data row
  110/physical line 111 — the owner retained both as distinct
  names/notes/locators/IDs and Root's portable `resource --id`
  command returned both exact IDs), Pi READY,
  `check-corpus`/`check-vector` passed; auxiliary `verify.log`
  `contiguous=false` compared a data row to a physical line — the
  exact locators are valid (`locator-verification.json` PASS) and
  the original evidence is preserved unchanged. Rows 126–150 /
  151–175 / 176–192 stay separately owner-gated. AC-52 keeps
  `verified (component)` at 424 records / catalog rev 8070;
  AC-54/AC-55 stay H3-A–H3-N; all other AC statuses unchanged.
  The dated H3-N/frozen-proof-r2 evidence (1,152 pass / 5 skip /
  0 fail, 399-typed-resource input) remains a prior snapshot — no
  new full-suite claim. H3-O catalog/map/resource changes are
  uncommitted pending Root commit; no commit, Runtime or
  publication. No code, catalog, map, staged data, manifest,
  suite, commit or Runtime change; scoped doc-link, OKF and diff
  checks only.

* **Docs-only closeout — H3-M commit, H3-N palette wave-2 and
  AC evidence reconciliation (docs only; no approval):**
  `docs/next-actions.md` revision 57 and `docs/acceptance.md`
  revision 28 record the validated state on top of the earlier
  2026-11-18 entries. H3-M `colors.csv` rows 26–75 is closed at
  commit `ed5062a3` (`powers: integrate H3-M and compact CLI
  reports`) with the integrated proof
  `packages/powers/.tmp/integrated-h3m-cli-proof/receipt.json`:
  frozen suite 1,120 pass / 5 skip / 0 fail, same-input
  `check:manifests` stdout 122 B compact vs 1,025,524 B
  `--verbose` (9,166 outputs) and `check-okf` 233 B vs 5,117 B
  `--verbose` (77 documents), corpus 2,402 instructions and
  vector 52 batches; the default-root manifest-test drift is
  closed by a hermetic test and no token/time claim is made.
  H3-N `colors.csv` rows 76–100 was owner-approved ("Затвердити й
  застосувати 25 палітр"), applied as 25 `uupm-palette-*`
  records and independently validated: live catalog rev 8,069
  (`b5a237d2…`, 399 typed resources) / map rev 5,788
  (`d2833fc6…`), `colors.csv` 100 admitted / 92 deferred; apply
  result `packages/powers/.tmp/h3n-r25-apply-evidence/result.json`
  SHA-256 `8697c77c…0172`, D18 r25 aggregation `d5027460…` (50
  accept / 25 v4-manual on missing canonical-digest recompute,
  resolved by Root's 25 digest checks and owner 25/25 approval),
  Pi READY; the original 50-record
  `.tmp/h3n-palette-wave-2/` staging stays retained fallback
  history. Later waves rows 101–125 / 126–150 / 151–175 /
  176–192 stay owner-gated. AC-52/AC-54/AC-55 keep
  `verified (component)`; AC-22 stays `partial` with the real
  scratch replay (`packages/powers/.tmp/ac22-observed-replay/`,
  1 row / 3,483 bytes, byte-identical replay, Pi READY) while
  semantic dedup and Runtime stay open; AC-34 records the
  worktree declared-risk audit (103 pass / 0 fail, Pi READY)
  with declared provenance and no approval, staying `open`;
  AC-81 stays `open` with the D19 component authority/digest
  verified (20 pass / 0 fail, Pi READY) and H1
  wiring/dispatch/notification/adjudication open; AC-44
  unchanged/open; AC-50/AC-47/AC-57, delivery/Runtime and
  D-S8-5 formal coverage/Knip remain. H3-N and the D19/AC-34
  source/data changes are present uncommitted in the main
  worktree; combined full proof and Root commits are pending.
  No code, catalog, map, staged data, manifest, suite, commit or
  Runtime change; scoped doc-link, OKF and diff checks only.

* **Docs refresh — AC-ledger and D58 evidence reconciliation (docs
  only; no approval):** `docs/next-actions.md` revision 56 records
  the validated reconciliation on top of the H3-M docs.
  `acceptance.md` revision 27 (SHA-256 `44b50958…5933`, read-only
  here) carries the reconciled ledger: AC-48/AC-49/AC-51/AC-53/
  AC-56/AC-58 `verified (component)`, AC-50 `open` bounded to
  D57/H2 phase/fidelity evidence pending an exact owner decision,
  AC-47/AC-57 open Wondelai H1 sign-off, AC-59 owner-accepted, and
  AC-84/AC-85 `verified (component)` from
  `packages/powers/.tmp/d58-ac84-85-evidence/MATRIX.md` (14/6/4
  focused D58 logs; Pi READY component; AC-85 automatic-grouping
  rejection is manifest/schema-policy enforced with no direct
  negative fixture — disclosed). Reconciliation evidence:
  `packages/powers/.tmp/ac-ledger-evidence/rework/RESULT.md` — 47
  focused csv-intake/csv-map tests pass under Devin
  (`csv-tests.log` exit 0) and independently under Pi, with
  typecheck, doc-check, check-okf, format:check and scoped
  `git diff --check` all exit 0. The two completed
  evidence-reconciliation queue rows are closed; residual open
  follow-ups stay with the H1 owner-gated sign-off row (AC-47/
  AC-57) and a new owner-gated AC-50 row. No code, catalog, map,
  staged data, `acceptance.md`, commit or Runtime change.
* **H3-M `palette` wave-1 applied and independently validated:**
  the owner instruction to run implementation for the queue tasks
  approved the already-presented `colors.csv` rows 26–75 (physical
  lines 27–76). The assigned Devin child applied the staged wave
  locally; fresh Pi/GPT-6 Luna validation is READY on the same
  implementation fingerprint `sha256:3d89422b…0af11d` after
  absolute-path resolution (the earlier relative-`.tmp` Pi pass is
  not final). Evidence: D18 aggregation 150/150 accept
  (`AGGREGATION.json` `e383df8a…`), independent staged audit
  `independent-check.json` `b6f9c80b…` with 0 findings, and apply
  result `be41b35c…` `APPLIED_AND_VERIFIED`. Live baseline is
  catalog rev 8,068 (`9303f1bd…`, 2,402 instructions, 374 typed
  resources) and corpus-map rev 5,787 (`4eb5a2d0…`); distinct staged
  envelopes remain catalog `79605aa0…` / map `d1e7c27b…`. Palette is
  75 admitted / 117 deferred; next waves are rows 76–125,
  126–175 and 176–192 (50/50/17), with 76–125 next. Live-vs-staged
  catalog/map are equal except `updated_at`; 50/50 resource payloads
  are byte-identical. `check-corpus` and `check-vector` exit 0 in
  the apply evidence; aggregate suite/manifest rebuild and Root
  commit remain pending. No commit, Runtime acceptance or
  next-wave admission is claimed.
* **P0 product test gate — technical closure:** the evidence-backed
  full `bun run --cwd packages/powers test` gate is green under
  `TestReceipt/v1` `packages/powers/.tmp/p0-full-proof-r2/receipt.json`
  (assignment `powers-20261118-p0-full-proof-r2`, HEAD `99c0c1f9`,
  Bun 1.4.4, seed 20261019): 1,115 pass / 5 skip / 0 fail — 1,120
  tests across 57 files, 5,563 expectations, 697.34 s, exit 0 — with
  typecheck (117 files), `format:check`, `check-corpus` (0 issues,
  2,402 instructions), `check-vector` (52 batches) and `check-okf`
  (0 failures/warnings) all exit 0 and 20/20 SHA-256 binds matched.
  The r1 run `.tmp/p0-full-proof/` was red on an
  `sbvf-admission.test.ts` timeout; scoped timeout fixes strictly
  preserving assertions (the SBVF test keeps its existing CRLF)
  produced the green r2. This closes the P0 test gate technically
  only — it is not H3-L owner acceptance, not a commit and not
  Runtime acceptance.
* **Docs refresh:** `docs/next-actions.md` revision 52 refreshed the
  P0 status/evidence, revised the current H3-L technical/test
  summaries to cite the P0-r2 suite as the latest full-suite
  evidence (the red `.tmp/h3l-test.log` stays retained historic
  evidence), and corrected the H3-K failure attribution in the
  current queue — `.tmp/h3k-test.log` shows a `module-update.test.ts`
  hook timeout (6,684.80 ms) plus a `build-manifests.test.ts` CLI
  timeout (5,013.15 ms) and the post-timeout assertion at
  `tests/build-manifests.test.ts:1753`, not two build-manifests
  failures. Prior historic log snapshots are unchanged. H3-L stays
  prepared/uncommitted/awaiting owner acceptance; catalog rev 8,067
  (`b0404164…`) / map rev 5,786 (`ca0bb810…`) bindings preserved.

* **H3-L `style` wave-2 owner acceptance + docs closeout:** the owner
  instruction "Продовжуй розробку" at the explicit combined gate
  (H3-L acceptance plus staging-only preparation of the first
  `palette` wave) accepted H3-L rows 76–88 — 13 `uupm-style-*`
  `VPReferenceResource/v1` records closing `styles.csv` at 88/88
  admitted, 0 deferred. Bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3L-RECEIPT.md`
  finalized from `H3L-RECEIPT-DRAFT.md` (kept unchanged as frozen
  evidence): catalog rev 8,067 (`b0404164…`), map rev 5,786
  (`ca0bb810…`), 324 typed `resources[]` entries; D18 aggregation
  13/13 accept — 39/39 verdicts accept, 0 amend/reject/manual;
  independent deterministic recount ALL CLEAN; hy4-flash-free
  validation READY 0 findings (draft-reported, no standalone
  retained artifact). Full suite green under `TestReceipt/v1`
  `.tmp/p0-full-proof-r2/receipt.json` (SHA-256 `77d33259…f6f0`):
  1,115 pass / 5 skip / 0 fail, 697.34 s, exit 0; earlier failing
  runs retained historically. `next-actions.md` revision 53 closes
  P1 and queues P2: `colors.csv` rows 26–75 preparation is
  authorized staging-only — no palette wave acceptance inferred;
  rows 76–192 stay owner-gated. `acceptance.md` revision 25 extends
  AC-52/AC-54/AC-55 evidence to H3-A–H3-L (324 records, catalog
  rev 8067); statuses stay `verified (component)`. 167 deferred
  `colors.csv` rows and wave sizes 50/50/50/17 unchanged. The H3-L
  product changes were uncommitted at HEAD `99c0c1f9` at that
  writing; the H3-L commit `efb62665` is now observed and further
  integration is Root-owned. This is component evidence — not
  delivery or Runtime acceptance.
* **Docs refresh — remaining-work authority (docs only; no approval):**
  `docs/next-actions.md` revision 54 adds the dated remaining-work
  authority section and reconciles current queue wording. It records
  the technically closed P0 gate, owner-accepted H2 (1,434 rows
  dispositioned), owner-accepted H3-A–H3-L (`styles.csv` 88/88), the
  staged-only H3-M `colors.csv` rows 26–75 candidate pending owner
  acceptance/CAS apply (assigned executor implements; Root owns
  integration/commit), and the still-open host/delivery/publication/
  Runtime plus external Knip gates. The queue now carries dedicated
  rows for D-S8-4 (owner choice of live host-session evidence, a
  second physical host/OS or OS evidence, or an explicit reduced
  scope; only one Windows host with four local/CLI paths to date)
  and D-S8-5 (formal package receipt bound to stable release inputs
  with applicable check coverage and explicit Knip classification;
  the P0-r2 suite 1,115/5/0 is a distinct witness). It removes the
  duplicate conditional catch-all and the duplicate marketplace
  external row (publication stays with the delivery owner-inputs
  row), corrects F/AC-22 to component mechanical replay only with
  real event/semantic evidence still open, distinguishes Wondelai H1
  sign-off from the separate D58 AC-84/AC-85 goal, notes S/M/L are
  relative planning estimates and owner-decision rows are deferred
  rather than executable today, and records the observed H3-L commit
  `efb62665`. It also records the live Wondelai map recount (421
  file entries, 56 split to 749 unique instruction IDs, 365
  rejected, zero pending selection) and marks older
  25-file/297-instruction and selected-text wording historical. Live
  catalog/map remain rev 8,067/5,786; no source/catalog/map/test/
  acceptance/sidecar/archive change, no H3-M apply, no commit and no
  Runtime claim.

* **Source-task documentation refresh (docs only; no
  source/catalog/map change, no approval):**
  `docs/next-actions.md` revision 66 and
  `docs/task-plan-step-h.md` revision 11 record the measured state
  from the read-only audit
  `packages/powers/.tmp/source-task-refresh-adfe7566/inventory.json`
  (SHA-256 `fddc75ac…`): 10 pinned snapshots (8 methodology donors
  incl. `uupm`, `wondelai-skills` candidate,
  `open-knowledge-format` format reference) plus `vida-runtime`
  not cloned; catalog rev 8,073 / 2,402 instructions / 491 typed
  resources, map rev 5,792. H2 stays owner-accepted (1,434 rows =
  1,414 admitted / 20 rejected / 0 deferred; svelte L53 admitted
  KEEP_ATOMIC via VECTOR batch 48); H3 is complete through H3-R with
  all five admitted CSVs fully dispositioned (app-interface 32 /
  colors 192 / icons 105 / styles 88 / typography 74); AC-52
  evidence runs through R. Six unmapped UUPM CSVs (2,394 rows) and
  unpinned `poteto-plugins` stay owner-gated. Four companion JSON
  files at the UUPM pin support source assessment. The queue now separates evidence
  prep/read-only, owner decisions, bounded-scope engineering
  follow-ups, conditional and Agent-owned tracks from retained
  closed/deferred evidence. Runtime acceptance remains separate.

## 2026-11-17

* **Task-queue refresh (docs only; no approval):** `docs/next-actions.md`
  was refreshed to 2026-11-17 with the measured H3-L state and the
  remaining gates. Live bindings are catalog revision 8,067
  (`b0404164…`, 2,402 instructions, 324 typed `resources[]` entries) and
  corpus-map revision 5,786 (`ca0bb810…`). `styles.csv` worktree
  disposition is 88/88 admitted with H3-L rows 76–88 prepared, while
  owner-accepted style rows remain 75/88 pending the H3-L owner gate.
  H2 is owner-accepted with 1,434 rows dispositioned (1,414 admitted /
  0 deferred / 20 rejected), and H0 baseline reconciliation is complete.
  The retained full suite `packages/powers/.tmp/h3l-test.log` is red:
  1,113 pass / 5 skip / 2 fail / 1 error, exit 1 — one unnamed
  `module-update.test.ts` beforeEach/afterEach hook timeout, one
  `build-manifests.test.ts` actual-Bun-CLI timeout, and one post-timeout
  unhandled `expected exitCode 0, received 1` at
  `tests/build-manifests.test.ts:1753`. The queue now tracks P0
  test-gate diagnosis, P1 H3-L owner decision/scoped commit, and P2
  `colors.csv` rows 26–192 in owner-gated waves of 50/50/50/17 with the
  first wave rows 26–75. No H3-L acceptance, commit, admission or
  Runtime claim is made.
* **H3-K `style` wave-1 pilot — implemented, reviewed and
  owner-accepted:** styles.csv rows 26–75 materialized as 50
  `uupm-style-*` `VPReferenceResource/v1` records via the
  `--remainder --limit 50` bounded-wave mode (catalog rev 8066
  `70a451e5…`, map rev 5785 `840f3b26…`; **311 typed resources**).
  Payload is 28 verbatim string fields mapped positionally from
  styles.csv columns 1–28 (column `No` excluded); single
  styles.csv provenance locator per record. styles.csv now stands
  at 75 admitted / 13 deferred (rows 76–88 — wave-2). No code
  changes: the bounded-wave mechanism was reused unchanged.
  Independent hy4-flash-free validation READY 0 findings
  (owner-authorized substitute for the Luna seat); D18 delegated
  panel: 30 blind reviews (10 batches × 3 protocols), aggregation
  **50/50 accept — 0 amend / 0 reject / 0 manual** (no
  adjudication needed). Five reviewers hit output token limits and
  were retried script-driven via `h3k-d18/check-batch.ts`. Bound
  receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3K-RECEIPT.md`
  with evidence `h3k-d18/`. Full `bun test` reported 1,113 pass /
  5 skip / 2 fail / 1 error — the same deterministic
  `build-manifests.test.ts` default-root `--check` timeout debt
  as H3-J (test-infrastructure, not a product defect). Eight stray
  zero-byte files from earlier shell quoting accidents at the
  repository root were removed during closeout. Remaining H3
  deferred rows are 180 across `styles.csv` (13) and
  `colors.csv` (167), each behind a separate owner gate.
* **H3-J `font-pairing` wave-1 pilot — implemented, reviewed and
  owner-accepted:** typography.csv rows 26–74 materialized as 49
  `uupm-font-pairing-*` `VPReferenceResource/v1` records via the
  `--remainder --limit 49` bounded-wave mode (catalog rev 8065
  `06aaf219…`, map rev 5784 `16b6988e…`; **261 typed resources**).
  Payload carries dual-source provenance: typography.csv row
  locator plus one google-font-licenses.json family locator per
  unique heading/body font (`font_licenses`, `license_source`).
  **typography.csv is now fully dispositioned: 74/74 admitted,
  0 deferred.** No code changes. Wave sizing follows the
  2026-11-17 consilium (devin-a/b + Luna): 50-record waves ordered
  typography → styles → colors, 7 waves total. Independent Luna
  validation READY 0 findings; D18 delegated panel: 30 blind
  reviews (10 batches × 3 protocols), aggregation raw 39 accept /
  10 amend / 0 reject / 0 manual → **49/49 accept after orchestrator
  adjudication** of the 10 `font_licenses` key-order amend verdicts
  (canonicalJson sorts object keys recursively for every record;
  member order is not semantic). Nine reviewers hit output token
  limits and were retried (later retries script-driven via
  `h3j-d18/check-batch.ts`). Bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3J-RECEIPT.md`
  with evidence `h3j-d18/`. Full `bun test` reported 1,113 pass /
  5 skip / 2 fail / 1 error where both failures are the
  deterministic `build-manifests.test.ts` default-root `--check`
  timeout (real check now ~39 s > test budget as the corpus grew —
  test-infrastructure debt, not a product defect). Remaining H3
  deferred rows are 230 across `colors.csv` (167) and
  `styles.csv` (63), each behind a separate owner gate.
* **H3-I `icon-list` wave-4 pilot — implemented, reviewed and
  owner-accepted:** icons.csv rows 76–105 materialized as 30
  `uupm-icon-*` `VPReferenceResource/v1` records via the
  `--remainder --limit 30` bounded-wave mode (catalog rev 8064
  `c65f3225…`, map rev 5783 `84d42324…`; **212 typed resources**).
  **icons.csv is now fully dispositioned: 105/105 admitted,
  0 deferred.** No code changes: the H3-G mechanism was reused
  unchanged. Independent Luna validation READY 0 findings; D18
  delegated panel: 18 blind reviews (6 batches × 3 protocols),
  aggregation **30/30 accept — 0 amend / 0 reject / 0 manual**
  (four reviewers hit output token limits and were retried once
  each with an early-write instruction). Bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3I-RECEIPT.md`
  with evidence `h3i-d18/`. Full `bun test` reported 1,114 pass /
  5 skip / 1 fail where the single failure is the known
  `build-manifests` concurrent-run flake (passes standalone).
  Remaining H3 deferred rows are 279 across `typography.csv`
  (49), `colors.csv` (167), `styles.csv` (63), each behind a
  separate owner gate.
* **H3-H `icon-list` wave-3 pilot — implemented, reviewed and
  owner-accepted:** icons.csv rows 51–75 materialized as 25
  `uupm-icon-*` `VPReferenceResource/v1` records via the
  `--remainder --limit 25` bounded-wave mode (catalog rev 8063
  `3fd1be08…`, map rev 5782 `88fa6835…`; **182 typed resources**).
  icons.csv now stands at 75 admitted / 30 deferred (rows 76–105 —
  the final wave). No code changes: the H3-G mechanism was reused
  unchanged. Independent Luna validation READY 0 findings; D18
  delegated panel: 15 blind reviews (5 batches × 3 protocols),
  aggregation **25/25 accept — 0 amend / 0 reject / 0 manual**.
  Bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3H-RECEIPT.md`
  with evidence `h3h-d18/`. A stray UTF-8 BOM in
  `docs/next-actions.md` (introduced by the H3-G docs commit
  `8978fb94`) broke `check-okf` frontmatter parsing and was removed
  in commit `94277b5a`; `check-okf` is clean again. Remaining H3
  deferred rows are 309 across `icons.csv` (30),
  `typography.csv` (49), `colors.csv` (167), `styles.csv` (63),
  each behind a separate owner gate.
* **H3-G `icon-list` wave-2 pilot — implemented, reviewed and
  owner-accepted:** icons.csv rows 26–50 materialized as 25
  `uupm-icon-*` `VPReferenceResource/v1` records via
  `--remainder --limit 25` bounded-wave mode in
  `materialize-resources.ts` (catalog rev 8062 `f7ba828f…`, map rev
  5781 `11d22c85…`; **157 typed resources**). icons.csv now stands
  at 50 admitted / 55 deferred (rows 51–105). The `--remainder`
  admissibility was tightened to ledger-deferred rowKeys only —
  previously admitted rows can never be re-admitted or re-slugged.
  Independent Luna validation READY 0 findings; D18 delegated panel:
  15 blind reviews (5 batches × 3 protocols), aggregation
  **25/25 accept — 0 amend / 0 reject / 0 manual**. Bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3G-RECEIPT.md`
  with evidence `h3g-d18/`; remaining H3 deferred rows are 334
  across `icons.csv` (55), `typography.csv` (49), `colors.csv`
  (167), `styles.csv` (63), each behind a separate owner gate.

## 2026-11-16

* **H3-F `standards-checklist` remainder pilot — implemented,
  reviewed and owner-accepted:** the final 7 deferred rows of
  `app-interface.csv` (rows 26–32) materialized as 7
  `uupm-standard-*` `VPReferenceResource/v1` records via the new
  `--remainder` mode in `materialize-resources.ts` (catalog rev
  8061 `ebaca4a4…`, map rev 5780 `f684a978…`; **132 typed
  resources**). The CSV is now fully dispositioned: 32/32
  admitted, 0 deferred. Independent Luna validation READY 0
  findings; D18 delegated panel: 6 blind reviews (2 batches × 3
  protocols), aggregation **7/7 accept — 0 amend / 0 reject /
  0 manual**. Bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3F-RECEIPT.md`
  with evidence `h3f-d18/`; `app-interface.csv` deferred count is
  now zero — remaining H3 deferred rows are 359 across
  `icons.csv`/`typography.csv`/`colors.csv`/`styles.csv`, each
  behind a separate owner gate.
* **E5a/E5b manifest targets extended per owner directive
  (D-S8-1 Option A, D-S8-2 Option B):**
  `config/plugin-manifest-inputs.json` targets are now
  `portable, codex, claude, cursor, muse-package, antigravity`;
  `devin`/`kimi`/`root-marketplace`/`muse`/`muse-catalog` stay
  deferred and `muse-catalog` is descoped from E5b. New outputs:
  `.claude-plugin/plugin.json` + `marketplace.json`,
  `.cursor-plugin/plugin.json`, and `.tmp` native formations for
  muse-package/antigravity — `build-manifests.ts --check` returns
  `{"ok":true}` for all six targets. `privacyPolicyUrl`,
  `termsOfServiceUrl` and `contact.email` remain unset pending
  owner values (schema-optional; no public claim made). Host
  installation, publication channel (D-S8-3) and Runtime
  acceptance remain open. `tests/plugin-payload.test.ts` target
  assertion updated to the approved set.
* **H0 baseline doc reconciliation + fresh gate evidence:** the
  stale "H0 documentation acceptance and `.69` fixture parity
  remain open" wording in `packages/powers/AGENTS.md` §5 and
  `next-actions.md` was reconciled with `task-plan-step-h.md`
  (H0 CLOSED at `fafb4015`) per the `.81` independent review —
  cumulative H0 baseline criteria MET, 0C/0I/2M where both minors
  are stale-text items. `.67` stays `NOT_CLOSED` as history.
  Separately, a fresh gate ran on stable HEAD `4db70aa6` (post
  H3-E): typecheck 117 files 0 errors, format clean,
  `check-corpus` 0 issues / 2,402 instructions, `check-vector`
  52 batches, `check-okf` clean, `bun test` 1,115 pass / 5 skip /
  0 fail — log at `packages/powers/.tmp/fresh-gate-20261116.log`.
  This is component evidence freshness, not a frozen package gate
  or Runtime acceptance.
* **Stage-8 minimal scenario — first dated host-run evidence:**
  the VP-8 candidate scenario (install → profile →
  `catalog-cli search/get` → `resource` → findings append →
  no-durable-state assertion) executed via
  `packages/powers/.tmp/stage8-20261116/run.ts` at HEAD `4db70aa6`,
  Bun 1.4.4, Node v26.13.1. All four rows PASS with clean state
  assertions: portable (direct CLI), opencode and pi
  (`install-plugin.ts --scope project` junctions, `--check` exit 0),
  codex (manifest/skill validation). Node runtime smoke on
  `resource --id uupm-icon-list` exit 0. Receipts and matrix notes
  under `packages/powers/.tmp/stage8-20261116/` (gitignored). Scope:
  install-target/CLI evidence on one Windows host — not live agent
  sessions, not Runtime acceptance; marketplace flows still gated
  on owner decisions D-S8-1..3.
* **H3-E `standards-checklist` typed reference resources pilot —
  implemented, reviewed and owner-accepted:** 25 `uupm-standard-*`
  `VPReferenceResource/v1` records materialized from
  `app-interface.csv` rows 1–25 via the same staging-first CAS
  materialization (catalog rev 8060 `ce135a33…`, map rev 5779
  `0e85c46b…`); the file has 32 data rows and rows 26–32 stay
  deferred with explicit pilot reasons. Payload contract: all 11
  CSV columns except `No` as 10 verbatim string keys
  (`category`, `issue`, `keywords`, `platform`, `description`,
  `do`, `dont`, `code_example_good`, `code_example_bad`,
  `severity`); slug derives from composite `Category`+`Issue`.
  Independent Luna validation READY 0 findings; the D18 delegated
  panel ran 15 blind reviews (5 batches ×
  delphi/adversarial/party, swe-2-flash-medium) with aggregation
  25/25 accept — 3/3 direct protocol accepts per record, 0 amend /
  0 reject / 0 manual, and no orchestrator adjudication
  (`h3e-d18/AGGREGATION.json` canonical `f705592a…`).
* **H3-E gates:** `bun test` 1,115 pass / 5 skip / 0 fail;
  typecheck 117 files; format check, `check-corpus` (0 issues),
  `check-vector` and `check-okf` all exit 0. The pinned Knip
  external conflict is unchanged and not claimed PASS.
* **H3-E acceptance:** the owner accepted the H3-E
  standards-checklist pilot on 2026-11-16 ("бери це все в роботу і
  реалізовуй") after the bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3E-RECEIPT.md`
  was assembled with `h3e-d18/` evidence. Scope is the pilot only:
  all five D15 resource types are now piloted — 125 typed
  resources live across H3-A/B/C/D/E for AC-52/AC-54/AC-55
  component evidence; deferred rows and remaining uupm data
  families await separate owner-approved gates. H3-E changes are
  committed with this documentation update — commit decisions are
  Root-owned.
* **H3-C `style` typed reference resources pilot — implemented,
  reviewed and owner-accepted:** 25 `uupm-style-*`
  `VPReferenceResource/v1` records materialized from `styles.csv`
  rows 1–25 via the same staging-first CAS materialization
  (catalog rev 8058 `35833e57…`, map rev 5777 `ad02beae…`); the
  file has 88 data rows and rows 26–88 stay deferred with explicit
  pilot reasons. Payload contract: all 29 CSV columns except `No`
  as 28 verbatim string keys; six donor `Status: deprecated` rows
  (20–25) admitted under positional-pilot parity with
  `payload.status` preserving the donor verdict. The D18
  delegated panel ran 15 blind reviews (5 batches ×
  delphi/adversarial/party, swe-2-flash-medium) with aggregation
  25/25 accept — 3/3 direct protocol accepts per record, 0 amend /
  0 reject / 0 manual, and no orchestrator adjudication
  (`h3c-d18/AGGREGATION.json` `13fa5cfe…`).
* **H3-C gates:** `bun test --coverage` 1,112 pass / 5 skip / 0
  fail with All files 100% funcs/lines; typecheck 117 files;
  format check, `check-corpus` (0 issues), `check-vector` and
  `check-okf` all exit 0. The pinned Knip external conflict
  (`issues: []`, exit 1) is unchanged and not claimed PASS.
* **H3-C acceptance:** the owner accepted the H3-C style pilot
  on 2026-11-16 ("роби все паралельно") after the bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3C-RECEIPT.md`
  was assembled with `h3c-d18/` evidence. Scope is the pilot
  only: AC-52/AC-54/AC-55 keep component evidence; the other two
  D15 resource types (`icon-list`, `standards-checklist`), the
  deferred typography/colors/styles rows and the remaining uupm
  data families await separate owner-approved gates. H3-A was
  committed at `49842c09`; all H3-B and H3-C product changes
  remain uncommitted at HEAD `49842c09` — the commit decision is
  Root-owned.
* **D19 algorithm delegation mechanism — implemented and
  independently validated:** `scripts/algorithm-delegation.ts`
  adds the decision-type registry (canonical exclusion floor +
  canonical allowed floor — new delegable types require the
  canonical registry, i.e. an owner decision), exact
  decision-type+scope matching, `VPStandingPreference/v1` and
  `VPAlgorithmOffer/v1` sealed artifacts with coherence rules,
  and SHA-verified preference loading via `verifyArtifact`.
  13 focused tests pass; typecheck, format and `check-corpus`
  exit 0. Luna review rounds: r1 CHANGES_REQUIRED (registry
  trust, forged preference bindings) → fixed; r2
  CHANGES_REQUIRED (caller-added allowed type) → fixed via
  `canonicalAllowedTypes`; r3 **READY, 0 findings**. Deferred by
  design: call-site wiring into human-loop instructions,
  algorithm execution/notification and per-decision SHA
  binding. Committed at `7972b8f7`.
* **H3-D `icon-list` typed reference resources pilot — implemented,
  reviewed and owner-accepted:** 25 `uupm-icon-*`
  `VPReferenceResource/v1` records materialized from `icons.csv`
  rows 1–25 via the same staging-first CAS materialization
  (catalog rev 8059 `0866cb7c…`, map rev 5778 `e7820907…`); the
  file has 105 data rows and rows 26–105 stay deferred with
  explicit pilot reasons. Payload contract: all 11 CSV columns
  except `No` as 10 verbatim string keys; `Icon Name` is the slug
  source. Independent Luna validation READY 0 findings; the D18
  delegated panel ran 15 blind reviews (5 batches ×
  delphi/adversarial/party, swe-2-flash-medium) with aggregation
  25/25 accept — 3/3 direct protocol accepts per record, 0 amend /
  0 reject / 0 manual, and no orchestrator adjudication
  (`h3d-d18/AGGREGATION.json` canonical `88bd625c…`).
* **H3-D gates:** `bun test` 1,115 pass / 5 skip / 0 fail;
  typecheck 117 files; format check, `check-corpus` (0 issues),
  `check-vector` and `check-okf` all exit 0. The pinned Knip
  external conflict is unchanged and not claimed PASS.
* **H3-D acceptance:** the owner accepted the H3-D icon-list
  pilot on 2026-11-16 ("Продовжуй") after the bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3D-RECEIPT.md`
  was assembled with `h3d-d18/` evidence. Scope is the pilot only:
  100 typed resources now live across H3-A/B/C/D for AC-52/AC-54/
  AC-55 component evidence; the last D15 resource type
  (`standards-checklist`), deferred rows and remaining uupm data
  families await separate owner-approved gates. H3-D changes are
  uncommitted at HEAD `7972b8f7` — the commit decision is
  Root-owned.
* **E5/Stage-8 reconnaissance:** read-only gap analysis
  delivered at `packages/powers/.tmp/e5-stage8-recon/PLAN.md` —
  production manifest inputs/outputs cover `portable`+`codex`
  only; claude/cursor/muse-package/antigravity lack production
  inputs; Muse catalog hard-blocked
  (`MANIFEST_MUSE_CATALOG_NOT_READY`, no digest contract);
  `.67` `NOT_CLOSED` is stale-bound; five owner decisions
  packaged for approval. No mutations; nothing claimed as
  Runtime acceptance.

## 2026-11-13

* **H2-D owner acceptance — H2 accepted:** The owner accepted H2 on
  2026-11-12. Bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H2D-RECEIPT.md`, SHA-256
  `857f3001f2fd2e4d665899c36c70bcb60172a3ac97d14c4b2103a6727d147251`,
  with evidence under `h2d-evidence/` in the same folder. Final
  state: corpus-map `VPCorpusMap/v3` rev 5774 (sha `7f02b5bf…`),
  catalog rev 8055 (sha `4a88ea15…`, 2,402 instructions), 52 VECTOR
  batches; H2-A2 fully dispositioned — 1,434 UUPM rows: 1,414
  admitted / 0 deferred / 20 rejected; P5 pilot + P6 batches 46–51
  applied; SBVF machinery luna-accepted; live family state 97
  bindings / 38 `VPInstruction/v3` family files / 97 variants.
  AC-82/AC-83 moved to `verified (owner, 2026-11-12)`; AC-84/AC-85
  unchanged (outside this acceptance scope).
* **H2-D gate results:** `bun test --coverage` 1,039 pass / 5 skip /
  0 fail with All files 100% funcs/lines/statements, exit 0;
  typecheck, format check, `check-corpus` (0 issues), `check-vector`
  (52 batches) and `check-okf` all exit 0; Node runtime `search`/`get`
  exit 0 under Node v26.13.1 with the H2-C receipt; independent
  disposition audit clean — 1,449 bindings, 0 missing/mismatched
  receipts.
* **Known limitation and unblock:** the pinned Agent knip gate exits
  1 with `issues: []` on the `knip.config.ts` self-entry — an
  external Agent/config conflict confirmed by the receipt, not a
  PASS; it remains an open item. H3-A typed reference resources is
  unblocked by the H2-D acceptance and ready to start pending owner
  go.

* **H3-A typed reference resources pilot — implemented, reviewed and
  owner-accepted:** `VPReferenceResource/v1` plus in-place
  `VPCatalog/v1` `resources[]` and `VPCorpusMap/v3` `admitted`
  resourceIds are live; `catalog.resource.get`, CLI `resource --id`,
  compose `--resource-id` and the shared 64,000-byte resource budget
  are implemented in the shipped portable scripts. 25
  `uupm-font-pairing-*` records materialized from `typography.csv`
  rows 1–25 via staging-first CAS materialization (catalog rev 8056
  `ad4afdc6…`, map rev 5775 `b76066b8…`); rows 26–74 stay deferred
  outside the approved pilot. The D18 delegated panel ran 15 blind
  reviews (5 batches × delphi/adversarial/party, codex gpt-6-luna)
  with aggregation 25/25 accept — 19 direct accepts plus 6
  orchestrator-adjudicated capacity manuals resolved on deterministic
  digest/file-sha/schema evidence; 0 amend / 0 reject
  (`h3-d18/AGGREGATION.json` `afdc56d0…`).
* **H3-A gates:** `bun test --coverage` 1,097 pass / 5 skip / 0 fail
  with All files 100% funcs/lines (1,102 tests / 56 files);
  typecheck 115 files; format check, `check-corpus` (0 issues),
  `check-vector` (52 batches) and `check-okf` all exit 0; Node
  v26.13.1 `resource`/`get --resource-id` smoke passed (Deno
  excluded). The pinned Knip external conflict (`issues: []`, exit 1)
  is unchanged and not claimed PASS.
* **H3-A acceptance:** the owner accepted the H3-A font-pairing pilot
  on 2026-11-13 after the bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3A-RECEIPT.md` (draft
  SHA-256 `763e0689…`) was assembled with `h3a-evidence/`. Scope is
  the pilot only: AC-52/AC-54/AC-55 carry component evidence; the
  other four D15 resource types, the 49 deferred typography rows and
  the remaining uupm data families await separate owner-approved
  gates. All H3-A product changes remain uncommitted at HEAD
  `e72fc5b8`; the commit decision is Root-owned.
* **H3-B palette typed reference resources pilot — implemented,
  reviewed and owner-accepted:** 25 `uupm-palette-*`
  `VPReferenceResource/v1` records materialized from `colors.csv`
  rows 1–25 via the same staging-first CAS materialization
  (catalog rev 8057 `966ca770…`, map rev 5776 `6b5d6f5f…`); rows
  26–192 stay deferred with explicit pilot reasons. The D18
  delegated panel ran 15 blind reviews (5 batches ×
  delphi/adversarial/party, swe-2-flash-medium) with aggregation
  25/25 accept — every record received 3/3 direct protocol accepts,
  0 amend / 0 reject / 0 manual, and no orchestrator adjudication
  was needed (`h3b-d18/AGGREGATION.json` `b40dd463…`).
* **H3-B gates:** `bun test --coverage` 1,102 pass / 5 skip / 0 fail
  with All files 100% funcs/lines (1,107 tests / 56 files);
  typecheck 115 files; format check, `check-corpus` (0 issues),
  `check-vector` (52 batches) and `check-okf` all exit 0; Node
  v26.13.1 `resource` smoke passed incl. type-mismatch and unknown
  negatives (Deno excluded). The pinned Knip external conflict
  (`issues: []`, exit 1) is unchanged and not claimed PASS.
* **H3-B acceptance:** the owner accepted the H3-B palette pilot
  on 2026-11-13 after the bound receipt
  `.agent-archive-20261113/work/h2-sbvf-option-b-20261106/H3B-RECEIPT.md` was
  assembled with `h3b-d18/` evidence. Scope is the pilot only:
  AC-52/AC-54/AC-55 keep component evidence; the other three D15
  resource types (`style`, `icon-list`, `standards-checklist`),
  the 49 deferred typography rows, the 167 deferred colors rows
  and the remaining uupm data families await separate
  owner-approved gates. H3-A was committed at `49842c09`; all
  H3-B product changes remain uncommitted at HEAD `49842c09` —
  the commit decision is Root-owned.

## 2026-11-12

* **P6 batch 46 — web-ux-pairs SBVF admission (first family batch):**
  the D58/P6 family-aware machinery (`scripts/sbvf-admission.ts`,
  `SBVFAdmissionManifest/v1` + `SBVFFamilyManifest/v1` per-batch slices
  in `config/`, admission-aware `sbvf-census`/`sbvf-plan`/`sbvf-apply`/
  `sbvf-verify`) admitted its first batch after owner approval:
  6 deferred stack rows became whole-cell family variants and 6
  `uupm-ux-*` singletons migrated into 6 `VPInstruction/v3` family
  files (net instruction count unchanged at 2,389; catalog rev 8049,
  map rev 5768). `H2FidelityReceipt/v2` receipts and a per-batch
  `H2FamilyAdmissionEvidence/v1` doc were generated; `sbvf-verify`
  outcome `verified`; `check-corpus` 0 issues. Owner rulings recorded:
  web-ux-pairs approved; `family-use-semantic-elements-24a21964`
  dissolved (svelte L53 reverts to KEEP_ATOMIC singleton, staged
  separately); evidence binding = stack-review JSON. Remaining
  family-held deferred rows: 66, in batches js-ts-web (14),
  xaml-mvvm (48, last) and misc-singletons-migration (3), plus 1
  blocked semantic-elements row pending its singleton apply.
* **P6 batch 47 — js-ts-web SBVF admission:** the second family batch
  applied after owner approval: 10 `VPInstruction/v3` families covering
  13 deferred→family admissions plus 9 singleton→family migrations
  (catalog 2,389→2,390, map rev 5769; plan SHA `4c0c719b…`). Owner
  ruling excluded `family-avoid-unnecessary-effects-d6b2db8c` — its two
  react variants shared the react.csv L9 SPLIT rowKey with subspan v2
  receipts, violating the D58 whole-cell/distinct-rowKey contract that
  census/plan did not mechanically enforce (machinery guard pending);
  the two react split singletons remain unchanged and the svelte member
  was admitted separately as a singleton (batch 48 sibling). Manifests
  finalized in `config/` with `approved_by=human:repository-owner`;
  `check-corpus` 0 issues. `sbvf-verify` could not complete: a tool bug
  maps single-component `.x` versionRange raws (`22.x`→`22.0`) so the
  angular `>=22.0.0` comparator finds no applicable variant; the apply
  agent independently verified all 22 variant selections via
  `catalogGet`/`catalogCompose` (22/22 correct). Verify fix pending.
* **P6 batch 48 — svelte.csv L53 singleton:** "Use semantic elements"
  admitted as `uupm-svelte-use-semantic-elements`
  (`VPInstruction/v1.2` + `H2FidelityReceipt/v1`, whole-cell cols 2–7)
  after the owner dissolved `family-use-semantic-elements-24a21964`
  (family-of-one); the HELD review entry is preserved and the ruling is
  recorded in `.tmp/h2a2-stack-review-rulings/owner-rulings.json`.
  Staging-first admit script copies to live only on `checkCsvSource`
  PASS; family-aware `variantFamilies`/`familyIds`/`variantBodyHashes`
  inputs were added after the first apply attempt correctly rejected
  the two js-ts-web svelte family bindings (empty maps, not corrupt
  data). Map rev 5770, catalog rev 8051 (2,391 instructions);
  dispositions 1,362 admitted / 52 deferred / 20 rejected;
  `check-corpus` 0 issues. Remaining deferred: xaml-mvvm (48),
  misc-singletons-migration (3), svelte avoid-effects singleton (1,
  staged; luna validation in progress).
* **P6 batch 49 — svelte.csv L48 singleton:** "Avoid unnecessary
  effects" admitted as `uupm-svelte-avoid-unnecessary-effects`
  (`VPInstruction/v1.2` + `H2FidelityReceipt/v1`, whole-cell cols 2–7)
  — the svelte member of the D58-excluded
  `family-avoid-unnecessary-effects-d6b2db8c`, admitted outside the
  family per owner ruling (second ruling in `owner-rulings.json`).
  First luna review returned CHANGES_REQUIRED on a stale staging
  snapshot (pre-js-ts-web baseline); staging was regenerated against
  live 5770/8051 — evidence merge carries both svelte singleton rows —
  and the admit script gained the same family-aware
  `variantFamilies`/`familyIds`/`variantBodyHashes` inputs as the L53
  script. Luna re-check ACCEPT; `--apply` PASS/0 issues. Map rev 5771,
  catalog rev 8052 (2,392 instructions); dispositions 1,363 admitted /
  51 deferred / 20 rejected; `check-corpus` 0 issues. Remaining
  deferred: xaml-mvvm (48, last family batch) +
  misc-singletons-migration (3).
* **P6 batch 50 — xaml-mvvm SBVF admission (last family batch):**
  18 `VPInstruction/v3` families covering 48 deferred→family
  admissions plus 7 singleton→family migrations (6 avalonia, 1
  react-native); `family-support-keyboard-navigation-b8dc783f`
  intentionally scoped to Avalonia+WPF (winui L34 SPLIT excluded per
  SR-105/D58). Owner-approved manifests in `config/`; regenerated
  plan SHA `eff1e3a1…`; `sbvf-verify` outcome `verified` — the
  `.x` versionRange fix (variantContextVersion, canonical expandRange
  semantics) landed before this apply, so no fallback was needed;
  check-corpus 0 issues. Map rev 5772, catalog rev 8053 (2,403
  instructions; −7 singletons, +18 families, +48 variants);
  dispositions 1,411 admitted / 3 deferred / 20 rejected. Remaining
  deferred: misc-singletons-migration (3 rows) — final batch.
  Machinery hardening landed and luna-accepted in parallel:
  `sbvf-verify` `variantContextVersion` (`.x`/wildcard range fix),
  D58 census guards in `validateManifest` (same-rowKey, subspan
  cells/receipts, SPLIT-row via unit status or >1 binding), and
  symlink-safe receipt/evidence containment
  (`fidelityReceiptPath`/`reviewEvidencePath` +
  `realContainedUnderRoot` realpath-under-root; `verifyReceipt` routed
  through it). Tests: sbvf-verify + sbvf-family-guards 7/7, typecheck
  clean.
* **P6 batch 51 — misc-singletons-migration (FINAL SBVF batch):**
  2 `VPInstruction/v3` families, 4 variants — 3 deferred admissions
  (swiftui L5 composition-over-inheritance, javafx L16 + swiftui L17
  spacing-and-padding) plus the flutter composition singleton
  migration. Owner-approved manifests in `config/`; regenerated plan
  SHA `396a1067…`; `sbvf-verify` verified; `check-corpus` 0 issues.
  Map rev 5773, catalog rev 8054 (2,404 instructions; +1 net).
  **UUPM corpus fully dispositioned: 1,414 admitted / 0 deferred /
  20 rejected across all 1,434 rows.** H2-A2 CSV semantic admission
  complete.
* **H2-SBVF P5 pilot applied:** owner chose a fresh plan over the
  superseded-pilot assessment. The two pilot families
  (`family-use-usestate-for-local-state-3bc378f6`,
  `family-use-usereducer-for-complex-state-fc948845` — IDs normalized
  to the `-<8hex>` convention) migrated 4 admitted singletons
  (react + react-native × useState/useReducer) into
  `VPInstruction/v3` family files; migration-only, no new admissions.
  Plan SHA `91d66675…`; `sbvf-verify` verified (variant bodies
  byte-identical, v1 receipts retained); `check-corpus` 0 issues.
  Map rev 5774, catalog rev 8055 (2,402 instructions, net −2);
  dispositions unchanged 1,414/0/20. AC-82/AC-83 family-form
  evidence now instantiated; H2-D receipt is the remaining gate.

## 2026-11-11

* **H2-A2 batches 41–45 — NF-01..NF-05 non-family KEEP_ATOMIC (lane
  complete):** the remaining five NF batches were applied sequentially
  via `.tmp/h2a2-nf-apply.ts --apply` after the independent luna
  re-check ACCEPTed all staging groups (849 files verified: zero
  non-array/bare-null `pattern_tags`, exactly 12 `pattern_tags: []`
  rows). NF-01 = 119 rows (html-tailwind, javafx; batch 41, catalog
  1,885), NF-02 = 98 rows (jetpack-compose, laravel; batch 42,
  catalog 1,983), NF-03 = 130 rows (nextjs, nuxt-ui; batch 43,
  catalog 2,113), NF-04 = 128 rows (nuxtjs, shadcn; batch 44, catalog
  2,241), NF-05 = 148 rows (svelte, swiftui, threejs; batch 45,
  catalog 2,389). The two D57 sibling-covered rejects were applied
  in-batch: `stacks/laravel.csv` L47 (NF-02) and `stacks/nextjs.csv`
  L61 (NF-03) flipped deferred→rejected with review reasons. The
  `pattern_tags: []` emitter fix required catalog `tag_exemptions`
  entries (pattern dimension) for the 12 empty-pattern rows — one
  added manually for the already-applied NF-01 row, eleven emitted by
  the engine for NF-02..05. `checkCsvSource` reported 0 issues per
  file on every apply; `check-corpus` 0 issues; live map revision
  5767 / catalog revision 8048. Final dispositions: **1,342 admitted /
  72 deferred / 20 rejected** — the deferred remainder is exclusively
  the 72 family-held rows pending the SBVF admission machinery (P6).

## 2026-11-11

* **H2-A2 batches 39–40 — NF-06/NF-07 non-family KEEP_ATOMIC:** the
  mechanical materialization engine `.tmp/h2a2-nf-apply.ts` (consilium
  template-primary decision) applied two of the seven NF batches:
  NF-06 = 133 rows (uno, uwp, vue; batch 39, catalog 1,673) and NF-07 =
  93 rows (winui, wpf; batch 40, catalog 1,766). Each row became a
  `VPInstruction/v1.2` singleton with template-generated verbatim-cell
  bodies, whole-cell `H2FidelityReceipt/v1` bindings on normative
  columns 2–7, `H2CsvPilotEvidence/v1` per stack, tags from the
  reviewed Category→tag authority table (142 categories; 38
  precedent-backed + 104 luna-reviewed proposals), per-stack
  `conditions_*` constants, and `deprecated-keep-atomic-v1` handling
  (42 + 0 deprecated rows materialized `status: active` with legacy
  scope in Applies To/conditions). Sibling-covered rejects are wired
  per batch (NF-02 laravel L47, NF-03 nextjs L61 — pending). All rows
  validated by `checkCsvSource` (0 issues), body-purity self-check and
  independent luna review before apply; live map revisions 5761/5762,
  catalog revisions 8041/8042. Dispositions after both batches:
  719 admitted / 697 deferred / 18 rejected. NF-01..05 remain staged
  pending final luna re-check of the `pattern_tags: []` fix.

## 2026-11-11

* **H2-A2 batch 38 — winui L34 SPLIT singletons:** `stacks/winui.csv` L34
  'Support keyboard navigation' is admitted as two
  `VPInstruction/v1.2` singletons —
  `uupm-winui-support-keyboard-navigation-tab-navigation` and
  `uupm-winui-support-keyboard-navigation-access-keys` — with exact
  code-point subspans on the Do cell (`[0,14)` / `[19,47)`, separator-only
  gap), `H2FidelityReceipt/v2` and `H2SplitEvidence/v1`. The review
  entry's `familyIds` stamp is resolved out of
  `family-support-keyboard-navigation-b8dc783f`: SR-105 and D58
  categorically exclude SPLIT rows from families and family bindings are
  whole-cell only, so the family plan's `split-family` label was an
  artifact (the xaml-mvvm batch drops to 48 rows at next regeneration).
  The row-level Don't exception is bound to both units and labeled
  row-level; the access-keys Code Good example binds only to the
  access-keys unit (sibling-scope). Col-10 'Applies To' coverage is
  recorded whole-cell per unit in the split evidence per the L57
  precedent. Staged under `.tmp/h2a2-winui-l34-staging/`, luna-validated
  (ACCEPT after one fix round), applied via
  `.tmp/h2a2-winui-l34-apply.ts --apply`; `checkCsvSource` 0 issues, live
  map revision 5760 / catalog revision 8040, catalog 1,540 instructions;
  VECTOR batch 38 recorded. Dispositions: 493 admitted / 923 deferred
  (all stack) / 18 rejected.

## 2026-11-11

* **H2-A2 batch 37 — Readable Font Size neutral v1.2 admission:**
  `ux-guidelines.csv` L68 is admitted as
  `uupm-ux-readable-font-size` (`VPInstruction/v1.2`, whole-cell
  `H2FidelityReceipt/v1`, `H2CsvPilotEvidence/v1`) following the
  consilium decision and the seven Mobile-sibling precedent: source
  context may say Mobile/Responsive, but the instruction stays
  neutral and no `mobile` applicability token is added to the
  vocabulary (literal platform matching has no any-of semantics).
  Staged under `.tmp/h2a2-rfs-staging/`, independently luna-validated
  (ACCEPT), then applied via `.tmp/h2a2-rfs-admit.ts --apply`;
  `checkCsvSource` 0 issues, live map revision 5759 / catalog
  revision 8039, catalog 1,538 instructions; VECTOR batch 37
  recorded; UX deferred remainder is now zero. The deferred set is
  924 stack rows.

## 2026-11-11

* **H2-A2 batch 36 — nuxt-ui L57 SPLIT + 9 duplicate rejects:**
  `stacks/nuxt-ui.csv` L57 is admitted as the
  `uupm-nuxt-ui-use-uinputdate-for-date-selection-use-range-when-needed`
  singleton: the range fragment binds locally with exact code-point
  subspans and the locale fragment cross-binds to the L71-derived
  `pass-locale-to-uapp` instruction (claim-equivalence, row-owned
  locators, `H2FidelityReceipt/v2` + `H2SplitEvidence/v1`), per the D57
  deferred-sibling amendment; AC-92 confirmed to cover normative cells
  only, so the `metadata-applicability` column is evidenced in the
  split evidence and frontmatter rather than bound. Nine
  REJECT_DUPLICATE rows whose coverage is by already-admitted
  instructions are resolved in `corpus-map.json` (html-tailwind ×2,
  javafx ×4, shadcn ×2, vue ×1; map revision 5758); laravel L47 and
  nextjs L61 remain deferred because their covering siblings are
  admitted only inside the same NF batch. Catalog 1,537; VECTOR batch
  36 recorded; `check-corpus` 0 issues.

## 2026-11-10

* **H2-D prerequisite closed — locator validation:** `csv-map.ts` now
  resolves every binding-cell `locator` and each `locators[]` entry
  against the owning parsed row per D56 §9 (integer line/row/column,
  one-based column of the bound cell, line within the cell's
  physical-line span) and requires receipt `locators` to mirror
  bindings; empty lists fail `CORPUS_CSV_LOCATOR_MISSING`. Added
  regression tests for wrong-column, unoccupied-line, invalid-type and
  empty-list cases in `tests/csv-map.test.ts` and updated
  `tests/check-corpus.test.ts` fixtures. Typecheck clean; focused
  tests pass; `check-corpus` reports 0 issues / 1,536 instructions —
  all 3,086 live binding cells already conform, so no corpus change.
  Independent luna validation accepted after two fix rounds.
* **H2-A2 post-apply verification:** after the batch-35 SPLIT apply and the
  D57 amendment, `check-corpus` reports 0 issues / 1,536 instructions;
  `check-vector` passes (35 batches, 1,536 instructions, 3,429 map records,
  1,258 baseline files); `check-okf` reports 73 concepts / 0 failures;
  `bun check` typecheck is clean (105 files); `format:check` passes; the
  five-document documentation check passes (98 local links, 0 failures);
  the full `bun test` suite passes 995 / 5 skipped / 0 failed across 50
  files when split into three batches — `module-update.test.ts` needs
  `--timeout 30000` because its product-copy `beforeAll` now exceeds the
  default 5s hook timeout (perf-only, passes cleanly).
* **H2-A2 stack SPLIT batch + D57 dedup amendment (owner-approved):** nine
  reviewed `stacks/*.csv` SPLIT rows are admitted as 21
  `VPInstruction/v1.2` singleton instructions (javafx L64 ×5, laravel
  L13/L48/L49 ×6, nuxt-ui L71 ×2, nuxtjs L38 ×2, uno L56 ×2, uwp L19 ×2,
  html-tailwind L60 ×2) with exact code-point subspan bindings under
  `VPCorpusMap/v3` and one `H2FidelityReceipt/v2` each, plus seven
  `H2SplitEvidence/v1` documents; `winui.csv` L34 stays deferred for the
  SBVF family batch. Applied from `.tmp/h2a2-stack-split-apply.ts
  --apply`; `checkCsvSource` reported 0 issues on all eight touched
  sources. The owner also approved the D57 deferred-sibling dedup
  amendment (same-batch sibling coverage, per-cell/per-fragment full
  coverage, cross-row subspan binding with row-owned locators), recorded
  in `decisions/D57-d18-h2-csv-admission.md`; nextjs L61 and laravel L47
  resolve as REJECT_DUPLICATE under it, nextjs L17 stays KEEP_ATOMIC,
  and nuxt-ui L57 awaits its split+cross-binding materialization.
* **H2-A2 stack semantic review (delegated flash + luna):** all 943
  deferred stack rows received per-row dispositions across 16 stack CSVs
  (ten parallel swe-2-flash-medium agents, nine luna validations with
  adjudicated corrections): consolidated 848 KEEP_ATOMIC, 10 SPLIT,
  9 REJECT_DUPLICATE and 76 HELD (72 SBVF-family members per D58 + 4
  intra-file duplicates later resolved by the D57 amendment). Dispositions
  and the family batch plan are staged under `.tmp/h2a2-stack-review/` and
  `.tmp/h2a2-family-plan.json`; the live corpus changed only via the
  SPLIT batch above.
* **H2-A2 staged SPLIT apply (owner-approved):** all 12 prepared D18 panel
  SPLIT rows are admitted — 11 `ux-guidelines.csv` rows (L42, L79, L97, L98,
  L101, L104, L108, L109, L110, L111, L117) and `stacks/react.csv` L9 — as
  31 `VPInstruction/v1.2` singleton instructions with exact code-point
  subspan bindings under `VPCorpusMap/v3` and one `H2FidelityReceipt/v2`
  each, plus two `H2SplitEvidence/v1` documents. The apply ran from
  `.tmp/h2a2-split-apply.ts` after a dry-run staging rehearsal; in-memory
  `checkCsvSource` over both touched CSV sources reported 0 issues,
  including whole-cell/subspan mode consistency and separator-only
  coverage gaps. `check-corpus` reports 0 issues / 1,515 instructions;
  catalog revision advanced with 31 sorted entries; `VECTOR.md` batch 34
  records 1,515 / 3,429 / 1,258. Deferred rows are now 944 (943 stack:
  8 SPLIT + 935 undispositioned; 1 held UX); `Readable Font Size` remains
  deferred pending an owner-approved `mobile` applicability token.
  H2 acceptance remains open.

* **H2-A2 SPLIT contract implemented:** amended [D56](decisions/D56-h2-contract.md)
  with exact code-point subspan binding for SPLIT rows and reconciled D58's
  family-only statement. Added optional `subspans` (`startCodePoint`,
  `endCodePoint`, `textSha256`) to `VPCorpusMap/v3` binding cells and
  `H2FidelityReceipt/v2` cells; the v2 map and v1 receipt shapes are unchanged.
  `csv-map.ts` now checks bounds, exact substring hashes, order/overlap within a
  binding cell, per-column whole-cell/subspan mode, separator-only gaps and
  exact receipt mirroring; v2 singleton receipts bind the instruction body hash.
  Added SR-111, AC-92, the D56/D58/index/next-actions trace and tests. Suite:
  994 pass / 5 skip / 0 fail. The live map stays v2; the v3 migration and the
  staged SPLIT apply need owner approval. No corpus, commit or push change.

* **H2-A2 next-task validation (SWE-2 Flash Medium):** independent read-only
  review returned CHANGES with one Important finding: `convert.ts` is also a
  strict `VPCorpusMap` consumer and belongs in the v3 migration. The task list
  now names it; the separator grammar is pinned in D56/SR-111; AC-82/AC-83
  evidence wording is clarified; and the binding-cell `locators` resolution gap
  is recorded as a pre-existing H2-D prerequisite. The review confirmed the
  counts, the subspan code/docs/schema contract, and the targeted, typecheck,
  corpus, OKF and docs checks; it did not complete the full suite. No code or
  corpus change.

* **H2-A2 held-row resolution and v3 migration applied:** `Touch Target Size`
  (ux-guidelines.csv line 23) is admitted as three singleton
  `VPInstruction/v2` instructions — `uupm-ux-touch-target-size-ios` (44pt),
  `uupm-ux-touch-target-size-android` (48dp) and a subspan binding on the
  existing `uupm-ux-target-size-minimum` (Web/WCAG) — each with an
  `H2FidelityReceipt/v2`; the catalog is 1,484 entries and the row is no
  longer held. `Readable Font Size` stays deferred pending an owner-approved
  `mobile` applicability token, because platform facts are conjunctive
  (D56/SR-82) and `[ios, android]` cannot express mobile-any-of; the
  conjunctive multi-value rule is now stated in D56 and SR-82 and covered by
  a new `applicability.test.ts` case. The live `corpus-map.json` migrated
  `VPCorpusMap/v2` → `v3` with singleton `variantId` values on every admitted
  CSV binding (471 after this admission), and `audit-report.ts`,
  `source-updates.ts`,
  `convert.ts`, `sbvf-census.ts` and `sbvf-plan.ts` are v3-aware (multi-binding
  admitted rows, `instructionIds` per census unit, plan-carried
  `bindingCounts`). `VECTOR.md` batch 33 records 1,484 / 3,429 / 1,258.
  Deferred-row totals: 956 deferred (12 UX incl. 1 held, 944 stack), 9
  rejected. H2 acceptance remains open.

## 2026-11-09

* **Global state validated (SWE-2 Flash Medium):** independent read-only
  validation returned READY with 0 Critical / 0 Important / 0 Minor. It
  confirmed all eight claims against live files and executed checks: 1,482
  catalog entries at revision 8,034 (682 modules / 332 singletons / 468 CSV);
  3,746 atomic records (2,946 module atoms, min 2 / max 8 / average 4.32); map
  revision 5,752 with 3,429 records and 1,434 CSV rows (468 admitted / 957
  deferred / 9 rejected); 468 fidelity receipts plus 16 pilot evidence files;
  9 donors / 1,258 files / 3,278 covered instructions all current with 0
  affected; a 3,746 → 1,482 compression (−60.43%) with atom count unchanged;
  981 pass / 5 skip / 0 fail at 100% functions/lines, typecheck 105 files,
  corpus 0, vector 32/1,482/3,429/1,258, OKF 73 concepts, docs 38 links; a
  revision-48 task queue with the stale P4b catalog before-image
  `ad60b5f5…` against the current `e91a2f7b…`; and 3,703 uncommitted paths
  under `packages/powers` with no commit or push. The plain `test` invocation
  exceeded the 5-minute foreground cap, so the validator used the identical
  coverage suite, which completed in 388s. No mutation was performed.

* **Task queue refreshed:** `docs/next-actions.md` now separates the open D58
  P5/P6 variant-family gate from the accepted D59 module campaign, records the
  applied 3,746 → 1,482 catalog with 682 carriers / 2,946 atoms and the READY
  `module-update` path (AC-91), updates the current package gate to 981 pass /
  5 skip / 0 fail at 100% functions/lines, and lists CSV module packaging and
  the H2-A2 957-row admission as candidate next scopes that still need owner
  approval. The D58 P5 plan is stale after D59 and needs a fresh prepared plan
  bound to the 1,482-entry catalog. No code or corpus change.

* **D59 module update path implemented:** added `scripts/module-update.ts` with
  prepared `plan/apply/verify/rollback` for a changed packaged atom. The plan
  keeps atom IDs, increments the carrier and catalog revisions, leaves the
  catalog count unchanged and targets only the module plus catalog (catalog
  last); apply binds the plan and review through the existing prepared batch,
  verify binds plan→manifest→review→receipt with the receipt schema/kind and
  exact plan/review refs, rejects synthetic or incomplete records and
  manifest/review-as-receipt substitution, checks payload/catalog/map/receipt
  state and compose parity, and preserves carrier status (active/disabled);
  rollback restores the old
  carrier/catalog newest-first. Tests cover all/subset
  updates, no-op and invalid atoms, schema/LF rejection, SHA/review/drift
  rejection, missing map/receipt, invalid profile, declared-exclusion parity and
  rollback. Suite: 981 pass / 5 skip / 0 fail; 100% functions/lines; typecheck,
  corpus, vector and OKF pass. Independent review returned READY with
  0 Critical / 0 Important / 0 Minor after the receipt-binding and
  disabled-status fixes. No real apply, commit or push. AC-91 carries the
  component evidence.

## 2026-11-08

* **D59 accepted — lossless instruction modules:** the repository owner
  accepted the lossless module contract and the applied campaign. Added
  [D59](decisions/D59-lossless-instruction-modules.md), the D16 module-carrier
  amendment, SR-106–SR-110, AC-86–AC-90 and the D59 traceability row. The
  applied campaign produced 682 carriers / 2,946 atoms, left 332 non-CSV
  singletons and 468 CSV entries top-level, moved the catalog 3,746 → **1,482**
  (−60.4%), and kept map revision 5,752 (3,429 records) and 468 receipt hashes
  unchanged. Integrity: 3,278 map atoms + 468 CSV atoms present exactly once,
  zero missing/unexpected/duplicates. Suite 980 pass / 5 skip / 0 fail, 100%
  functions/lines; typecheck, corpus, vector, OKF and docs checks pass. This is
  bounded Source acceptance, not installation or Runtime acceptance. Commit and
  push remain Root/owner actions.

* **H2-SBVF donor batch — gsd-core (7 batches):** applied 301 carriers /
  1,040 atoms. Batch SHAs/counts: (1) 50/179, `a906f0fa…b4ed8b`; (2) 50/141,
  `988374d8…5c45cc`; (3) 50/159, `d37449f0…aed086`; (4) 50/171,
  `0b8269a4…28530`; (5) 50/189, `d1444ad2…f72212`; (6) 50/198,
  `2123df19…6d9126`; (7) 1/3, `b9b0ea9a…1060da`; final catalog SHA
  `e91a2f7be64fd34340dc0c7fe6ba783bc4f86bca7258b8bca7dc83599fc728d4`,
  catalog 2,221 → **1,482**. Catalog revision 8,034; map and 468 receipts
  unchanged. All seven batches verify 0 issues; batch 4 exercised the declared
  exclusion compose-error parity; VECTOR rows 26–32.

* **H2-SBVF historical batch verification:** `module-batch verify` keeps the
  strict latest-state gate by default and accepts `--historical` for batches
  followed by later applies. Historical mode still verifies the batch
  plan/review/apply bindings, per-module parity, old-atom absence, map and
  receipt hashes, and that every batch module is present and unchanged in the
  current catalog; it skips only the historical final catalog count/SHA
  comparison. The conflict batch, the provenance batch and the final batch
  verify with 0 issues under the appropriate mode; a two-batch fixture covers
  strict failure, historical success and strict success for the latest batch.

* **H2-SBVF module scale campaign closeout:** the catalog moved 3,737 → **1,482**
  (−2,255 entries, −60.3%) across 682 lossless carriers; 1,014 non-CSV entries
  remain (682 modules + 332 singleton instructions) and all 468 CSV entries
  stay top-level. Map revision 5,752 with 3,429 atom records and 468 fidelity
  receipts are unchanged; every applied batch verified 0 issues, and
  `check-corpus`/`check-vector` pass at 1,482 / 3,429 / 1,258. Independent
  integrity check: all 3,278 map atoms and 468 CSV atoms are present exactly
  once (682 modules hold 2,946 atoms; 332 non-CSV singletons and 468 CSV
  entries remain top-level; zero duplicates or unexpected IDs). No commit,
  push or acceptance claim.

* **H2-SBVF donor batch — bmad-method (4 batches):** applied 157 carriers /
  626 atoms. Batch SHAs/counts: (1) 50/205, `62320726…f21c856`, catalog
  2,690 → 2,535; (2) 50/208, `2e40b841…7507d0`, 2,535 → 2,377; (3) 50/190,
  `8a67034e…c5d0d0`, 2,377 → 2,237; (4) 7/23, `d05f4a96…ba41e0`, final
  catalog SHA `69a125f9cdeda0cb8efb7547c64c96aab3cd20099b8f5e11d81dda0be765211d`,
  2,237 → **2,221**. Catalog revision 7,733; map and 468 receipts unchanged.
  All four batches verify 0 issues with full atom parity; VECTOR rows 22–25.

* **H2-SBVF donor batch — wondelai-skills (3 batches):** applied 121 carriers
  / 747 atoms. Batch 1: 50 carriers / 312 atoms, batch SHA
  `9ad763e3cdc252ed972f1f851b0510b387ad48b01a25315cfd4c342962cf0b1d`,
  catalog 3,316 → 3,054. Batch 2: 50 carriers / 298 atoms, batch SHA
  `fe8c19014125a26a8602dd0acf8782355a358cc1176eeafe7b91faeac045f921`,
  catalog 3,054 → 2,806. Batch 3: 21 carriers / 137 atoms, batch SHA
  `805ea8996e57fb5f41aac5bb1e5f44d1eb3cfdfc135a61ec544131385e3841fd`,
  final catalog SHA
  `5c60a24640bf1fb47148a683ecd5398f5eef342c7f9615aa7f422e525bfbbbd4`,
  catalog 2,806 → **2,690**. Catalog revision 7,576; map and 468 receipts
  unchanged. All three batches verify 0 issues with full atom parity; VECTOR
  rows 19–21.

* **H2-SBVF v1.2 provenance fix:** the wondelai batch verify initially
  reported 362 parity mismatches because the v1.2 loader parsed
  `path=...; sha256=...; locator=...` with the legacy path-to-end pattern,
  swallowing the optional attribution fields into `path`. The parser now
  accepts optional `sha256`/`locator` for v1.2 provenance as well; the batch
  re-verified with 0 issues and a regression test covers the format. The
  carrier payloads were byte-identical throughout; no data was lost.

* **H2-SBVF donor batch — addy-skills (2 batches):** batch 1 applied 50
  carriers / 292 atoms (batch SHA
  `fcde04d49789077ccc1a425b4582fb43f5fddfa1224dc92121fe4691c51ad8b6`;
  final catalog SHA
  `a37586cdf4cf134813c39666339eb95c79a37506002d57bba8403fc58cce41b0`;
  catalog 3,622 → 3,380). Batch 2 applied 11 carriers / 75 atoms (batch SHA
  `a5ea0263a8b7fd79aaf930be3384e1cb8e90e2c7f4c7f8ee17593ed4c02f0f72`;
  final catalog SHA
  `e7b565b20d0e6857ebdc294c9c47d89a073565faf1fce95d0289e39511be4dc7`;
  catalog 3,380 → **3,316**). Catalog revision 7,455; map and 468 receipts
  unchanged. Both batches verify 0 issues with all module parity true and
  module get fail-closed; `check-corpus` 0. VECTOR rows 17–18.

* **H2-SBVF donor batch — superpowers:** applied 13 carriers / 51 atoms from
  engineering, documentation and product/design source groups. Batch SHA
  `d0c02d330ee50ba5c541082ba557dddbab6648b1566af77951f644ae7c5104be`;
  final catalog SHA
  `0ca9d0a5456845d892970a13037b975191ae7c2880b343113d25a6fc2c7c12f0`;
  catalog 3,660 → **3,622**; catalog revision 7,394; map and 468 receipts
  unchanged. Batch verify: 0 issues, 13/13 module parity, module get
  fail-closed, `check-corpus` 0. VECTOR row 16.

* **H2-SBVF donor batch — matt-skills:** applied 14 carriers / 36 atoms from
  engineering, documentation and productivity source groups. Batch SHA
  `d28094a9ad68eb21cfb16ef97552d7fca21de5353b84d0c99a884ba93ec36adb`;
  final catalog SHA
  `5c6e6475ec033c8e4c9f17d83a2264c9be1d978bc970e239dd7213be29343686`;
  catalog 3,682 → **3,660**; catalog revision 7,381; map and 468 receipts
  unchanged. Batch verify: 0 issues, 14/14 module parity, module get
  fail-closed, `check-corpus` 0. VECTOR row 15.

* **H2-SBVF donor batch — ponytail:** applied 3 carriers / 15 atoms from two
  ponytail source groups. Batch SHA
  `63c4b48add68f2d207a06569b63d8df13aa4f22121c4fe28aaa4e4f4d8e8e020`;
  final catalog SHA
  `8c462970a4ead837fb69ac90efc11f0b81b9a4c39d978f63e8a23f97e16938f3`;
  catalog 3,694 → **3,682**; catalog revision 7,367; map and 468 receipts
  unchanged. Batch verify: 0 issues, 3/3 module parity, module get
  fail-closed, compose 9/5/2 (one module has a mandatory dependency; the
  closure check passed), `check-corpus` 0. VECTOR row 14.

* **H2-SBVF module canary — open-knowledge-format:** the owner-approved donor
  batch applied 10 chunked carriers for `open-knowledge-format` (53 unique
  atoms across 5 map-primary source groups; groups 29→8/8/8/5, 11 and 14
  chunked with shared atoms assigned once). Batch SHA
  `b89a54f6baa9d3b2fbc6b2b2694a84b632c2b4742f7577e133f6420255005c9f`;
  final catalog SHA
  `99c4978fccc19bc47c14f9b25cb44a0c8b29a173a0dd49f6314488dfc60b22ba`;
  catalog 3,737 → **3,694**; catalog revision 7,364; map revision 5,752 and
  468 receipts unchanged. Batch verify: 0 issues, 10/10 module parity,
  module get fail-closed, compose counts 2/8/8/8/5/2/8/2/8/2,
  `check-corpus` 0 issues. `check-vector` 13 batches / 3,694 / 3,429 / 1,258
  after the VECTOR row update. No commit or push.

* **H2-SBVF lossless source modules — M1/M2a and owner-authorized real pilot:**
  added the `VPInstructionModule/v1` reader path (parse, load, search, get,
  compose, browse), the module identity split in `check-corpus`, and the
  `module-plan/apply/verify/rollback` migration CLIs with manifest-SHA
  verification and unique rehearsal roots. The real pilot packaged 11 atoms into
  two carriers: GSD `module-gsd-core-agents-gsd-security-auditor-compact-md-40e93f83-c01`
  (3 atoms; plan SHA
  `46c3fb369d5d2630eda3941330da69eebded7937d3bd7ba997fe7a47169e9d98`;
  receipt `913b12d1e03e6343ed67e5a4dda81f8074aa2fbc5c8a13614810389ec9e31d9c`)
  and Addy `module-addy-skills-agents-security-auditor-md-4a372cf3-c01`
  (8 atoms; plan SHA
  `5b86987a20080d52b7c49bb38b310a758baa6f1e2c64808dec7b12f859cbfb8d`;
  receipt `c9ed7ac3d20f51b24a64cd91ba112f5e95d7b1251026cede24b168a7caf9c88d`).
  Catalog 3,746 → 3,737; catalog revision 7,354; map revision 5,752 and 468
  receipts unchanged; atom parity 11/11; module get fails closed with
  `CATALOG_MODULE_ATOM_REQUIRED`; compose expands 3 and 8 atoms. Post-pilot
  test reconciliation replaced fixed pre-pilot counts and top-level atom
  assumptions with derived values and a pre-pilot reconstruction from the two
  real module files. Full check: 968 pass / 5 skip / 0 fail, 100% functions and
  lines; typecheck, `check-corpus` (0 issues), `check-vector` (12 batches /
  3,737 / 3,429 / 1,258) and `check-okf` exit 0. The 11 atom files are deleted
  and the two module files are added in the working tree; no commit or push, no
  scale apply, no acceptance claim.

* **H2-SBVF post-pilot optimization:** `scripts/module-census.ts` now expands
  `VPInstructionModule/v1` carriers back into their member atoms, so the
  post-pilot census reproduces the atomic cohort counts: 3,737 catalog
  carriers, 468 CSV atoms, 3,278 non-CSV atoms, map-primary 908 groups /
  1,026 carriers / 1,494 current / 2,429 all-in; pilot cohorts 3 (GSD) and 8
  (Addy). Runtime 405 ms. `module-migration.ts` now reads `corpus-map.json`
  once per plan and reuses the parsed map for the receipt snapshot, and
  `module-verify` loads the catalog once instead of twice; Addy verify dropped
  from 2.5 s to 2.05 s with 0 issues. A pre-pilot GSD plan measured 582 ms.
  A fixture test covers carrier expansion. Full check: 969 pass / 5 skip /
  0 fail, 100% functions and lines; typecheck, `check-corpus`, `check-vector`
  and `check-okf` exit 0. No further corpus change; no commit or push.

## 2026-11-07

* **H2-SBVF module M0 — census, schema and contract proposal:** added the
  read-only module census, `VPInstructionModule/v1` schema, synthetic fixture
  tests and an unaccepted contract proposal in the existing H2-SBVF work area.
  Cap-8 census: map-primary 908 groups / 1,026 carriers / 1,494 current / 2,429
  all-in; first provenance donor+path 929 / 1,050 / 1,518 / 2,453; path-only
  928 / 1,049 / 1,517 / 2,452. Catalog: 3,746; CSV atoms: 468; non-CSV atoms:
  3,278. Census runtime: 340 ms. The GSD pilot is 0 at the exact map-primary
  path and 3 by provenance; the Addy pilot is 8 map-primary and 7 by first
  provenance. This source-group mismatch is recorded for owner resolution
  before rehearsal. No corpus, catalog, map, instruction or receipt changed;
  no module was applied; no acceptance or owner approval is claimed.

* **H2-SBVF P4b — apply/rollback/verify rehearsal:** added the same-process
  apply path, reviewed reverse batch, read-only parity verifier and fixture-copy
  integration coverage. Rehearsal plan SHA
  `2db034afff0a30dfd8342662dcb23428b9b9077f7a45e56dc4156bde1a7960b4` applied
  2 families / 4 variants across 8 targets; catalog 3,746 → 3,744 and map 468
  bindings (464 singleton + 4 family). Verification passed body parity,
  family get/compose, non-family instruction checks, receipt hashes and corpus
  checks. Reviewed rollback restored the original bytes and passed
  check-corpus. The rehearsal used only an isolated `.tmp` product copy; the
  real corpus, catalog, map, instructions and receipts are unchanged. No real
  apply, acceptance claim, commit or push.

* **H2-SBVF P4a — pilot manifest and dry-run plan:** added the owner-approved
  two-family pilot manifest (React/React Native `useState` and `useReducer`),
  prepared-batch delete targets in `convert.ts`, and the read-only
  `sbvf-plan.ts` planner. Real dry-run plan SHA
  `2db034afff0a30dfd8342662dcb23428b9b9077f7a45e56dc4156bde1a7960b4`:
  2 families, 4 variants, 8 targets, 4 deletions; map 468 bindings = 464
  singletons + 4 family; catalog 3,746 → 3,744; target order families → map →
  deletes → catalog last. No corpus, catalog, map, instruction or receipt
  change; no apply; no acceptance claim. P4b apply/rollback/verify and the
  owner-approved P5 apply remain open.

* **H2-SBVF P3 implemented:** added the read-only UUPM row census, the
  `SBVFFamilyManifest/v1` schema and corpus-bound manifest validation. The real
  census verifies 3,746 catalog instructions and 1,434 CSV rows: 468 admitted,
  957 deferred and 9 rejected; it proposes 44 exact-title and 1 near candidate
  groups, with 5 eligible pilot proposals. The current map yields 944 deferred
  stack rows = 935 KEEP_ATOMIC + 9 SPLIT; the earlier 943-row figure excluded
  the react.csv SPLIT from an earlier batch, so 944 is consistent with the 957
  deferred total minus 13 UX rows. The 850/93/8 source-classification breakdown
  is not encoded row-by-row and remains a baseline-only note, not a data
  mismatch. Outputs are in the existing H2-SBVF work folder.
  Read-only P3: no corpus, catalog, map, instruction or receipt changes; no
  H2/AC-85 or Runtime acceptance claim. Owner approval and P3 independent
  review remain pending.

## 2026-11-06

* **D58 Source-bound variant families accepted (P0 documentation scope):** added
  [D58](decisions/D58-source-bound-variant-families.md), amended D16 to permit
  only the reversible owner-approved family migration, and added SR-102–SR-105
  plus open AC-82–AC-85. AC-74–AC-81 were already allocated, so the new
  acceptance criteria use the next free IDs. `next-actions.md` records H2-SBVF,
  P0–P6 and the census reconciliation; the existing H2-A2 item is unchanged.
  No corpus or code change, source admission, H2 acceptance or Runtime claim.

* **H2-A2 stack group admitted:** 211 KEEP_ATOMIC `angular`, `astro`,
  `avalonia` and `flutter` rows are admitted with 211 delegated
  `H2FidelityReceipt/v1` files and four SWE-2 batch evidence records. Angular,
  Avalonia and Flutter returned READY; Astro returned CHANGES for 11 tag
  misfits, and the exact recommended tags were applied. Catalog revision 7,352;
  corpus map 5,752; corpus 3,746 instructions; 957 rows remain deferred (13 UX,
  9 SPLIT stack, 935 undispositioned stack). `check-corpus` and `check-vector`
  pass. No H2 acceptance, source admission or Runtime claim changed.

* **H2-A2 stack batch admitted:** 107 KEEP_ATOMIC `react.csv` and
  `react-native.csv` rows are admitted as `uupm-react-*` and
  `uupm-react-native-*` instructions with 107 delegated
  `H2FidelityReceipt/v1` files and five SWE-2 batch evidence records. Five
  reviews returned 107 READY and 9 duplicate rejections; the rejected rows are
  terminal `rejected` map dispositions with reasons, not admitted instructions.
  Catalog revision 7,351; corpus map 5,751; corpus 3,535 instructions; 1,168
  rows remain deferred (13 UX, 1 SPLIT stack, 1,154 undispositioned stack).
  `check-corpus` and `check-vector` pass. No H2 acceptance, source admission or
  Runtime claim changed.

* **H2-A2 react-performance batch admitted:** 44 KEEP_ATOMIC
  `react-performance.csv` rows are admitted as `uupm-react-perf-*` instructions
  with 44 delegated `H2FidelityReceipt/v1` files and two SWE-2 batch evidence
  records. Both reviews returned READY, 0 Critical / 0 Important; the only
  findings are coarse existing pattern tags and one reviewer-recommended
  `lru-cache-cross-request` retag to `cache-layering`. Catalog revision 7,350;
  corpus map 5,750; corpus 3,428 instructions; `check-corpus` and `check-vector`
  pass. 1,284 CSV rows remain deferred (11 SPLIT UX, 2 held UX, 1,271 stack).
  No H2 acceptance, source admission or Runtime claim changed.

* **H2-A2 Mobile batch admitted:** 7 KEEP_ATOMIC deferred Mobile
  `ux-guidelines` rows are admitted as `uupm-ux-*` instructions with 7 delegated
  `H2FidelityReceipt/v1` files. Three blind SWE-2 protocols (V3 Delphi, V2
  Adversarial, V4 Party chat) returned READY for the 8-row proposal, 0 Critical
  / 0 Important; `Touch Target Size` is held for SR-82 applicability because its
  Mobile label conflicts with the Web clause. The batch resolves the
  collapsed-duplicate rule: no semantic merge where the normative cells differ.
  Catalog revision 7,349; corpus map 5,749; corpus 3,384 instructions;
  `check-corpus` and `check-vector` pass. 1,328 CSV rows remain deferred (1 held
  Mobile, 12 non-Mobile including 1 held, 44 react-performance, 1,271 stack). No
  H2 acceptance, source admission or Runtime claim changed.

* **Powers queue and retrieval acceptance actualized:** `next-actions.md`
  revision 29 replaces the superseded 2026-11-02 open list with the current
  H2-A2 / H2-D / H3-A / E5a-E5b / D19 / D16 / Stage 8 / external-Knip set,
  records 884 pass, 4 skip, 0 fail, catalog revision 7,348, 100.00% functions
  and lines, and the 2026-11-06 retrieval hardening. `acceptance.md` AC-69–AC-72
  is re-bound to 68 recorded cases, one split-intent ambiguity case and
  `--strict`. The now-unreachable pattern fallback in `catalog-cli.ts` was
  removed; the coverage gate is green again. No acceptance state, installation
  or Runtime claim changed.

* **Retrieval ranking, ambiguity and strict bootstrap:** `catalogFindTags` now
  ranks exact/name/alias/description tiers, with more name tokens and an earlier
  tag-name token first; `resolveIntent` reports `confidence`, `runnerUp` and
  `patternSource`; `search --for` labels a frequency pattern
  `(default for capability)`, prints `ambiguous:` with the runner-up, and
  `--strict` exits 3 on a weak or ambiguous resolution. Unprofiled search says
  `discovery only` on stderr; the pagination hint now names `tags --query`.
  Catalog revision 7348 adds English and Ukrainian requirements-document aliases
  (`БФТ`, `бізнес-вимоги`, `системні вимоги`, `критерії приймання`, `ТЗ`, BRD,
  SRS, business/system requirements, technical specification, acceptance criteria)
  and ADR/runbook aliases. The catalog has no separate requirements-document
  capability; these aliases point to `clarify-requirements` as the nearest
  existing owner and do not create a second contract. `vp-mode` and
  `vida-bootstrap` descriptions, examples and the sidecar retrieval block are
  updated; SR-93/94/95/96 are reconciled; the benchmark now has 68 recorded
  cases plus a split-intent ambiguity case. Agent `instructions --path` now
  returns `INSTRUCTION_NOT_FOUND` with valid names and a nearest name instead of
  a raw filesystem error.

* **Bootstrap instruction lookup route documented:** `vida-bootstrap/SKILL.md`
  now says to read `vp-mode` for an instruction/catalog lookup, and
  `bootstrap-orchestrator.md` Start step 1 names `catalog-cli.ts search`/`tags`/`get`;
  ad-hoc `rg` is not a substitute. `AGENTS.md` §3 no longer asserts a machine PATH
  fact and points to the project sidecar, which now records the observed Bun PATH,
  the pinned executable and PowerShell UTF-8/quoting limits. `skill-contract.test.ts`
  covers the bootstrap route. This is a docs/context fix; no product behavior or
  acceptance state changed.


* **H1 AC-59 accepted by the owner:** the 25-file Wondelai pilot is the
  accepted baseline for scaling the D18 donor-admission method. Receipt
  `AC-59-RECEIPT.json` SHA-256
  `49df3c107aaa422857f754d0e2b76e4859d2c66d54559e7ba8d2519a35f548d9`
  binds baseline `54f48894` (2,529 instructions, 8 donors, 1,202 files) to
  treatment `13c04900` (2,839 instructions, 9 donors, 1,227 files). D18 covered
  391 units with 230 accept, 80 amend, 0 merge, 81 reject, 8 manual resolutions
  and 0 unresolved; 13 rework events; 8h10m baseline-to-last and 7h09m
  first-to-last. Accepted limitations: commit-time timing, no independent
  rerun, two reviewed-plan byte sets not retained and delegated-model review.
  This closes AC-59 only. H2 acceptance, source admission, legal clearance and
  Runtime acceptance remain separate.

* **H2-C Node runtime evidence recorded:** the shipped catalog subset ran under
  Node v26.13.0; `search --for "test design" --all` exited 0 with 4,478 stdout
  bytes and exact-ID `get` exited 0 with 1,733 bytes. Receipt
  `H2-NODE-RUNTIME-RECEIPT.json` SHA-256
  `36f2952fb15f7c47f61e330939f0a0f6299bf919fef883872e0ad017fe964fd1`.
  Deno is excluded from scope by the owner decision of 2026-11-06 because it is
  not used in this project.

* **D56 H2 contract recorded:** added
  [D56](decisions/D56-h2-contract.md), the tracked home for the H2 contract
  approved by the repository owner on 2026-11-05. The record binds the approved
  source draft SHA-256
  `d225913e2c7a986a5f8a0e75b85afde504c489d0d7bf73194ed35f61e709928e`,
  the council approval record SHA-256
  `f8447f772b5c16177de72c2f83829e9206e12248291294e79198775525702259`
  and the Node runtime receipt. The council result was 1 APPROVE,
  5 APPROVE_WITH_CHANGES and 0 REJECT after four rounds, with all Critical and
  Important findings fixed. The agreed product placement is the existing
  `docs/decisions/` folder; no separate `docs/contracts/` or
  `docs/specifications/` convention exists. The record links to the canonical
  system specification and acceptance criteria without duplicating their text.
  This is contract approval, not H2 acceptance, source admission, legal
  clearance or Runtime evidence.

* **H2-B coverage gate restored:** the package suite now reports **874 pass,
  4 skip, 0 fail** over 878 tests, and `bun test --coverage` passes at **100.00%
  functions and 100.00% lines** under the unchanged 1.0 threshold. Typecheck
  passes 77 files. Added focused tests for the H2 applicability, CSV intake,
  fidelity, validator, applicator, catalog CLI, bootstrap registry, donor
  triage, source baseline, and vector gates. The new tests found and fixed two
  defects: CLI `get` now accepts repeatable `--id` as the contract requires, and
  `requiredContext` tokens for `runtime`/`platform` now map to the plural
  context dimensions instead of always resolving as missing. Removed the unused
  `strings` helper and a redundant registry family check, and exported a few
  pure helpers used by the focused tests. H2-B is closed; H2-D now depends only
  on H2-A.

* **H2-A UUPM source gate and mechanical CSV intake:** admitted
  `nextlevelbuilder/ui-ux-pro-max-skill` as donor `uupm` at revision
  `56ea9cf174ed86786187daa9de0e6247cb0747e4` (MIT, Copyright 2024 Next Level
  Builder), with attribution in `NOTICE` and the pinned clone under the product
  donor root. Added 24 allowlisted CSVs under `src/ui-ux-pro-max/data`
  (`ux-guidelines.csv`, `react-performance.csv`, 22 `stacks/*.csv`) and mapped
  all **1,434** parsed rows in `VPCorpusMap/v2` with exact row/cell hashes,
  locators and a terminal disposition. Every row is currently `deferred` with
  reason `pending semantic review and instruction materialization`; no CSV
  instruction or fidelity receipt is admitted by this mechanical intake.
  `check-corpus` reports 0 issues over 3,278 instructions; `check-vector`,
  `check-source-updates` and the donor manifest remain green. The Markdown-only
  map consumers accept v2 and use only `files`; `parseCorpusMap` now rejects an
  unknown map schema. Owner extended D18 to H2 for the later semantic batches.
  This closes the H2-A source gate and row coverage, not CSV semantic admission,
  H2 acceptance or Runtime acceptance.

* **H2-A2 UUPM UX batches 2-4:** admitted the remaining 74 non-Mobile
  `KEEP_ATOMIC` rows from `ux-guidelines.csv` in three batches, bringing the UX
  total to **99 instructions**. Each new instruction has a delegated
  `H2FidelityReceipt/v1` and a map binding covering every normative cell. The
  evidence files are `pilot-evidence-2.json`, `pilot-evidence-3.json` and
  `pilot-evidence-4.json`; catalog revision 7,347; corpus map revision 5,748;
  `check-corpus` reports 0 issues over 3,377 instructions. The remaining 1,335
  rows are deferred: 7 Mobile UX rows, 12 SPLIT UX rows, 2 held applicability
  rows and 1,154 stack rows. H2 acceptance remains open.

* **H2-A2 UUPM UX pilot admitted:** admitted 25 `ux-guidelines.csv` rows as
  `uupm-ux-*` instructions. Each instruction preserves the normative title,
  description, direction, exception, examples, platform and severity; each has
  an `H2FidelityReceipt/v1` with `reviewer.kind: delegated`, actor
  `agent:opencode`, model `opencode-go/deepseek-v4.1-flash`, the batch evidence
  SHA-256 and exact row/cell locators. The 25 map rows changed from `deferred`
  to `admitted` with bindings covering every normative cell. Catalog revision
  7,344; corpus map revision 5,745; `check-corpus` reports 0 issues over 3,303
  instructions; `check-vector` reports 3,303 instructions / 3,429 map records /
  1,258 baseline files. The remaining 1,409 CSV rows stay deferred. This is
  H2 semantic admission for the pilot, not H2 acceptance or Runtime acceptance.

* **D57 D18 extension for H2 CSV admission:** the owner extended the D18
  three-protocol delegated review to H2 CSV semantic admission on 2026-11-06.
  `docs/decisions/D57-d18-h2-csv-admission.md` records the scope. Delegated
  `H2FidelityReceipt/v1` entries are accepted only with `reviewer.actor`,
  `reviewer.model` and an evidence path/hash; human review remains the default
  for non-H2 sources and any binding outside D57. This is a separate decision
  from D56 and does not change the approved contract's normative rules.

## 2026-11-05

* **H2 applicability applicator:** added `scripts/apply-applicability.ts`,
  which rewrites a v1.2 instruction to `VPInstruction/v2` with the escaped
  one-line applicability scalar, validates the declaration before writing and
  updates the catalog digest/revision. This is the separate H2 applicability
  pipeline; `convert.ts` itself still keeps Markdown instructions at v1.2.
  Tests: 809 pass, 4 skip, 0 fail; typecheck 75 files.

* **H2 fidelity receipts wired into CSV validation:** `check-corpus` now loads
  each binding's `fidelity` reference from the corpus root, verifies its
  SHA-256, and checks `H2FidelityReceipt/v1` for exact instruction, source
  rowKey, cell hashes, locators, `reviewer.kind: human`, `verdict: READY` and
  evidence binding. Missing or mismatched receipts fail validation. Tests:
  807 pass, 4 skip, 0 fail; typecheck 73 files.

* **H2 fidelity receipt schema:** added
  `config/h2fidelityreceipt.v1.schema.json` with explicit cell locators, the
  human/delegated reviewer shape and the delegated-model requirement. H2
  admission still requires `reviewer.kind: human` under SR-89 until D18 is
  separately extended. Tests: 806 pass, 4 skip, 0 fail; typecheck 73 files.

* **H2 converter v2 preservation:** `convert.ts` now dispatches the corpus-map
  schema by marker, validates `VPCorpusMap/v2` with the v2 schema and preserves
  existing `csvSources` while adding Markdown file records. Metadata preparation
  accepts v2 maps and still rejects unknown markers. Instruction rendering keeps
  `VPInstruction/v1.2`; H2 applicability remains an applicator step. Tests:
  804 pass, 4 skip, 0 fail; typecheck 72 files.

* **H2 CLI `get` exact-ID mode:** `catalog-cli.ts get` now returns exact
  instruction rows with the applicability result when `--profile` is omitted;
  supplying `--profile` preserves the compose-backed batch behavior. This
  resolves the contract's CLI `get` routing requirement without breaking the
  existing profile-based batch. Tests: 803 pass, 4 skip, 0 fail; typecheck
  72 files.

* **H2 CSV intake and CLI context flags started:** added the strict CSV parser,
  hash/identity helpers and `csvSources` checker in `scripts/csv-intake.ts` and
  `scripts/csv-map.ts`; `check-corpus` now validates v2 `csvSources` against the
  allowlist, pinned donor bytes, row/cell hashes, locators, dispositions,
  bindings and merged targets. Added `--applicability-context` and
  `--context-file` to search/explain/get/compose/evaluate; context files are
  repository-relative, UTF-8 JSON and capped at 1 MiB. Tests: 802 pass, 4 skip,
  0 fail; typecheck 72 files. The CLI `get` exact-ID re-route, converter v2
  emission, the real UUPM donor/allowlist entry and full H2 acceptance remain
  open.

* **H2 v2 applicability implementation started:** added
  `config/vpinstruction.v2.schema.json`, `config/vpcorpusmap.v2.schema.json`,
  `config/h2-applicability-vocab.json`,
  `config/h2-applicability-aliases.json` and
  `config/h2-csv-allowlist.json`. Added the applicability parser, version
  parser and evaluator in `skills/vp-mode/scripts/applicability.ts`; the catalog
  now loads `VPInstruction/v2` lazily, exposes applicability on search/get,
  filters optional compose selections, blocks required selections with
  `CATALOG_REQUIRED_SELECTION_UNAVAILABLE`, and partitions
  `decision.evaluate` with `applicability-unresolved`. `check-corpus` accepts
  v2 instruction and map markers, validates the decoded applicability, and
  keeps unknown markers failing closed. The approved contract is
  `.tmp/panel/donor-migration-architecture-20261025/h1-pilot-25/H2-CONTRACT-DRAFT.md`;
  the six-session council record is
  `consilium-h2-approval/APPROVAL-RECORD.md`. CSV intake, CLI flags, the
  converter v2 path and full H2 acceptance remain open. Tests: 794 pass,
  4 skip, 0 fail; typecheck 68 files; corpus 3,278; vector/source/OKF pass.

* **H2 h2-8 web-typography source admitted:** 12 `InstructionSpec` drafts from
  the h2-8 D18 aggregation (12 admitted / 4 reject / 0 merge / 0 unresolved;
  spec manifest
  `5fdfcb1a980dc033d944d3e0384fffa2b3c0a4532866d6c93d3c9e7530a8b0fa`).
  Rejected units are the title/introduction, the Typography Framework container
  heading, Further Reading and About the Author; the seven framework sections
  are admitted as `u6`-`u12`. D55 added `set-web-type` and nine patterns;
  `scoring-rubric`, `mistake-list` and `diagnostic-questions` are reused, and
  D54 `typographic-hierarchy` is not reused. Three capability exemptions cover
  score, common mistakes and quick diagnostic. Packet SHA-256
  `8d9db40b9633b5f896e214f40747f7c52fc94aeaf36e4239c7a557d5ebcbcabd`;
  committee SHA-256
  `56dab6f046e618919088cfe5d19596984162e767954ab17d6fc130bed3ab4bb4`;
  reviewed plan SHA-256
  `fce53732a4cc7484a55c5d0775258c2ecc782129771a05a83625e43d97e39225`;
  applied plan SHA-256
  `dddb8643aa40ac5c28679391ac8fbc0223761215e00b1407d6733e0dc227104e`.
  This is **H2 source admission**; structured applicability under the H2 v2
  contract remains pending. Rights are `VPSourceAttribution/v1` with
  `rightsLineage: HOLD`. All three D18 protocols and the plan review ran on
  Devin `swe-2-flash-medium`; the review returned READY with three Minor notes
  (trailing-newline line counter, preserved source-internal heading-spacing
  contradiction, differing sha-pinned selection rationale strings), none
  requiring a plan change. Apply returned `applied` with all 14 targets observed
  as `intended`; receipt
  `e114367d64106f6ee1cba6569d00714c73afa34c1b9ec515620199398f570c00`.
  Baseline rebuilt to 9 donors / 1,258 files; corpus 3,278; catalog revision
  7,343; map revision 5,742. This closes source admission for all eight H2
  families (`release-it`, `technical-documentation`, `high-perf-browser`,
  `ios-hig-design`, `microinteractions`, `steve-jobs-design-review`,
  `top-design`, `web-typography`).

* **D55 web typography tags accepted:** `catalog.json` gains the `set-web-type`
  capability and the `invisible-typography`, `type-context`,
  `reading-mechanics`, `typeface-evaluation`, `purposeful-type-choice`,
  `type-pairing-contrast`, `readable-measure`, `type-level-contrast` and
  `fluid-type` patterns for `web-typography`. Catalog revision 7,331 before the
  instruction apply. The tags are metadata only and do not admit any source.

* **H2 h2-7 top-design source admitted:** 17 `InstructionSpec` drafts from the
  h2-7 D18 aggregation (17 admitted / 3 reject / 0 merge / 0 unresolved; spec
  manifest
  `9568641f61552bb8b9afe816515b9e82ed0a7d7e50de04b8280fcb2b155740c0`).
  Rejected units are the Seven Pillars container heading, Further Reading and
  About the Author; the seven pillar sections are admitted as `u8`-`u14`. D54
  added `art-direct-web-experience` and ten patterns; `scoring-rubric`,
  `mistake-list` and `diagnostic-questions` are reused. Six capability
  exemptions cover score, bands, categories, formula, common mistakes and quick
  diagnostic. Packet SHA-256
  `46d9a855765ef267925b757591147486b16547ea68e6279c203f88344235aa9d`;
  committee SHA-256
  `c2b0fb3db1bb980b86a1e14c2adad20801e4b6f31d52481e3c0b566dc4c41af8`;
  reviewed plan SHA-256
  `33e10f088a37903a26b094fa56d3f043c2193be4402f7cbf018355d47ae225a3`;
  applied plan SHA-256
  `3cd8bb48209284711e9ee3f4325a50de6a188dbc0a3a2613f259fde04587f7b1`.
  This is **H2 source admission**; structured applicability under the H2 v2
  contract remains pending. Rights are `VPSourceAttribution/v1` with
  `rightsLineage: HOLD`. All three D18 protocols and both plan reviews ran on
  Devin `swe-2-flash-medium`; the first review returned CHANGES on the dangling
  `u10` animation-patterns pointer, which was removed, and the re-review
  returned READY 0/0/0. Apply returned `applied` with all 19 targets observed as
  `intended`; receipt
  `7414d24841329e8bb3bbf77d02cd602721d7e34d1d7e0d6461ed31611db94728`.
  Baseline rebuilt to 9 donors / 1,257 files; corpus 3,266; catalog revision
  7,321; map revision 5,730.

* **D54 high-craft web experience tags accepted:** `catalog.json` gains the
  `art-direct-web-experience` capability and the `award-winning-craft`,
  `typographic-hierarchy`, `compositional-tension`, `choreographed-motion`,
  `invented-palette`, `scroll-narrative`, `performance-as-design`,
  `craft-detail`, `signature-first-order` and `responsive-build-order`
  patterns for `top-design`. Catalog revision 7,304 before the instruction
  apply. The tags are metadata only and do not admit any source.

* **H2 h2-5 microinteractions source admitted:** 10 `InstructionSpec` drafts
  from the h2-5 D18 aggregation (10 admitted / 4 reject / 0 merge / 1 manually
  resolved split; spec manifest
  `cbd87ad14652fa2cf87edb96b58367e8a07c704ec0181bd730a30e77c9fb63c9`).
  Rejected units are the title/introduction, the framework heading, Further
  Reading and About the Author; `u1` was a three-way split resolved as reject
  with the three protocol rationales recorded. D52 added
  `design-microinteraction` and six patterns; `microinteraction-feedback` is
  reused unchanged from D43. Three capability exemptions cover score, common
  mistakes and quick diagnostic. Packet SHA-256
  `c37fb698bacff2345dcd95436c0932acabbad7a73995da45f6d5f0cf9faa83c2`;
  committee SHA-256
  `f9a838607bc3d9d7dc4974869e208e5a9f2c4f02a591875a390b25f6d9aa673a`;
  reviewed plan SHA-256
  `ba63452c2004e573afd3a9828306b40ecb1776a7754422effb5abf690d6b989e`;
  applied plan SHA-256
  `f84c75b3634fc85056a725481e8726e6e4ce89a6829d173c677d419d5e4d3930`.
  This is **H2 source admission**; structured applicability under the H2 v2
  contract remains pending. Rights are `VPSourceAttribution/v1` with
  `rightsLineage: HOLD`. All three D18 protocols ran on Devin
  `swe-2-flash-medium`; the first plan review returned CHANGES because the
  packet was built before the h2-6 tag additions advanced the catalog, and the
  rebased review returned READY 0/0/0. Apply returned `applied` with all 12
  targets observed as `intended`; receipt
  `bbf8136223ac5808f2caa69ed7a6fdb2febc670d8701319594d5bc459c23f67a`.
  Baseline rebuilt to 9 donors / 1,256 files; corpus 3,249; catalog revision
  7,293; map revision 5,713.

* **H2 h2-6 steve-jobs-design-review source admitted:** 12 `InstructionSpec`
  drafts from the h2-6 D18 aggregation (12 admitted / 3 reject / 1 merge / 0
  unresolved; spec manifest
  `bfadda2bdc627de26942105c8e64699d482de6b85640c6268bce8f6185744d29`).
  `u12`, the required review template, merged into `u11` Running the Review by
  V3 and V4; rejected units are the framework heading, About the Author and
  Further Reading. D53 added `review-product-design` and nine patterns;
  `customer-experience` is not redefined. D52 microinteraction tags are present
  in the same catalog revision, but their instruction batch is not yet admitted.
  Packet SHA-256
  `3560727d06fa913f4759fa6a8e53102d6e1954f6a1bc08b0151da9b44a43ebf4`;
  committee SHA-256
  `36a6a56fd1499851684153a87b5227f5084c1035637ec57a19b2e0c36c58caf8`;
  reviewed plan SHA-256
  `e279ace8dc8efd1248e43ac69c9064ac11865c20af13ccf639a85271548c20fe`;
  applied plan SHA-256
  `8eed09c5a9eb132bc715f81722207c3440cd249c92de89346a276ae010ab22c1`.
  This is **H2 source admission**; structured applicability under the H2 v2
  contract remains pending. Rights are `VPSourceAttribution/v1` with
  `rightsLineage: HOLD`. All three D18 protocols and both plan reviews ran on
  Devin `swe-2-flash-medium`; the first review returned CHANGES on two Important
  and three Minor findings, all fixed, and the re-review returned READY 0/0/0.
  Apply observed all 14 targets as `intended` but reported
  `partial-or-unknown` because the post-publish corpus check rejected three
  `microinteractions-*` exemptions carried ahead of the h2-5 batch.
  Reconciliation removed only those three premature exemptions; the 12 h2-6
  instruction targets still match the plan, and `check-corpus` returned 0 issues
  for 3,239 instructions. Receipt
  `96bbcc70edbcd7b0f03b8b7b783b0c019b8bf2648feeb611cbbd2eeab39a5637`.
  Baseline rebuilt to 9 donors / 1,255 files; catalog revision 7,283; map
  revision 5,703.

* **D53 product design review tags accepted:** `catalog.json` gains the
  `review-product-design` capability and the `design-review-method`,
  `experience-backwards`, `subtractive-simplicity`, `ruthless-focus`,
  `behavioral-design`, `end-to-end-ownership`, `demo-driven-review`,
  `back-of-fence-standard` and `binary-design-verdict` patterns for
  `steve-jobs-design-review`. Catalog revision 7,271 before the h2-6
  instruction apply. The tags are metadata only and do not admit any source.

* **D52 microinteraction tags accepted:** `catalog.json` gains the
  `design-microinteraction` capability and the `trigger-state`,
  `predictable-rules`, `response-timing`, `loop-mode`, `signature-moment` and
  `interaction-simplification` patterns for `microinteractions`.
  `microinteraction-feedback` is reused unchanged from D43. Catalog revision
  7,261 before the h2-6 tag additions. The tags are metadata only; the
  microinteractions instruction batch is not yet admitted.

* **H2 h2-4 ios-hig-design source admitted:** 12 `InstructionSpec` drafts from
  the h2-4 D18 aggregation (12 admitted / 5 reject / 0 merge / 1 manually
  resolved three-way split; spec manifest
  `c4a1dce91c82dbaa00e97d27c8994a347ecb35000494c911651a86df8492a25d`).
  Rejected units are the title, the framework heading, Beyond Core UI, Further
  Reading and About the Author; `u15` was resolved as reject by the orchestrator
  with the three protocol rationales recorded. D51 added
  `design-ios-interface` and nine iOS patterns; three capability exemptions
  cover score, common mistakes and quick diagnostic. Packet SHA-256
  `ef975d2ed0249a3f73c07d99b4362fb86a16ee60c46208b670ee79ada1a13457`;
  committee SHA-256
  `fd50c1d4b9a9e7fbf2970f8c454464645cb16522e2e236db5441d9493596a2c5`;
  reviewed plan SHA-256
  `e50d5f5762d966eead8210e5c66e6a9e50ff055877e19915f7163686f0cbcb3f`;
  applied plan SHA-256
  `5f69877d0a8648200558ce9fffa4684da87ddbaa87dde297b778bdda7eaf08b8`.
  This is **H2 source admission**; structured applicability under the H2 v2
  contract remains pending. Rights are `VPSourceAttribution/v1` with
  `rightsLineage: HOLD`. All three D18 protocols and the plan review ran on
  Devin `swe-2-flash-medium`; review returned READY 0/0/1 (a paraphrased
  touch-target wording, accepted as faithful). Apply returned `applied` with
  all 14 targets observed as `intended`; receipt
  `9bfb90c8a7b7d7459dcd198775bed67af714ce0cecf89fd54fe0a383250e11a0`.
  Applied: 12 instructions, catalog, map; baseline rebuilt to 9 donors / 1,254
  files; corpus 3,227; catalog revision 7,254; map revision 5,691.

* **D51 iOS interface tags accepted:** `catalog.json` gains the
  `design-ios-interface` capability and the `ios-platform-idiom`,
  `ios-safe-area`, `dynamic-type`, `semantic-color`, `ios-navigation`,
  `native-control`, `ios-accessibility`, `sf-symbols` and `ios-gesture-haptic`
  patterns for `ios-hig-design`. Catalog revision 7,242. The tags are metadata
  only and do not admit any source. This is H2 source admission; structured
  applicability under the H2 v2 contract remains pending.

* **H2 h2-3 high-perf-browser source admitted:** 12 `InstructionSpec` drafts
  from the h2-3 D18 aggregation (12 admitted / 2 reject / 0 merge / 0
  unresolved; spec manifest
  `3aff505734c172322742361442e2c6afdb2c4e63a560bc245264017e22705349`).
  Rejected units are Further Reading and About the Author. D50 added
  `optimize-web-performance` and six performance patterns; five exemptions (3
  capability + 2 pattern) cover score, mistakes, quick diagnostic, apply and the
  framework overview. Packet SHA-256
  `4c65f62d890347c67d010d8c60552e16ef61fa61cbd5c04791a2cb84d4ef2fb1`;
  committee SHA-256
  `f7b5f0167aab7199e7b7b5a4f3e4448d331e7f5fb8bb541930d62bbdddc7cdb8`;
  reviewed plan SHA-256
  `0fc9e912fb61fca5603a2287be67c268c8205988d9344d8478d121eb339795b5`;
  applied plan SHA-256
  `05eda4eaac41e31a923b9575f69e748040b178f014324b501e9b6689ba6a6b9f`.
  This is **H2 source admission**; structured applicability under the H2 v2
  contract remains pending. Rights are `VPSourceAttribution/v1` with
  `rightsLineage: HOLD`. All three D18 protocols and the plan review ran on
  Devin `swe-2-flash-medium`; review returned READY 0/0/0. Apply returned
  `applied` with all 14 targets observed as `intended`; receipt
  `ab4e4a2f243744da34347d01d072d54d62429f7461c918d4ffb3f3422cf7aeac`.
  Applied: 12 instructions, catalog, map; baseline rebuilt to 9 donors / 1,253
  files; corpus 3,215; catalog revision 7,232; map revision 5,679.

* **D50 browser-performance tags accepted:** `catalog.json` gains the
  `optimize-web-performance` capability and the `latency-budget`,
  `protocol-version-choice`, `critical-render-path`, `cache-layering`,
  `core-web-vitals` and `realtime-transport` patterns for `high-perf-browser`.
  Catalog revision 7,220. The tags are metadata only and do not admit any
  source. This is H2 source admission; structured applicability under the H2 v2
  contract remains pending.

* **H2 h2-2 technical-documentation source admitted:** 13 `InstructionSpec`
  drafts from the h2-2 D18 aggregation (13 admitted / 1 merge / 3 reject / 0
  unresolved; spec manifest
  `379ac1081bf742bcfd913cf8c701bd0ceebd04002f897ec279d71775a97fb4bf`).
  Rejected units are the framework heading, About the Source and Further
  Reading; u13 merged into u12. D49 added eight documentation patterns on the
  existing `write-technical-prose` capability; three capability exemptions cover
  score, mistakes and quick diagnostic. Packet SHA-256
  `76161e2e3506b71067db5f2ee391c244cc7e0c0eb53632dc9ffa909f75fea96b`;
  committee SHA-256
  `402b883c3048cbc364312bf3be8e56626a9da77f7324d83e751696d98a4b5ee3`;
  reviewed plan SHA-256
  `cb334d5e492e70b69d4382b7135bede9d336b727668bece3c374c7cd1c2b8cd2`;
  applied plan SHA-256
  `7d36ed505d0ff9f15c797cabc919a66adf2f444e39c3d94c000286ebc00c553f`.
  This is **H2 source admission**; structured applicability under the H2 v2
  contract remains pending. Rights are `VPSourceAttribution/v1` with
  `rightsLineage: HOLD`. All three D18 protocols and the plan review ran on
  Devin `swe-2-flash-medium`; review returned READY 0/0/0. Apply returned
  `applied` with all 15 targets observed as `intended`; receipt
  `36faa18d52d29b846226c2416f0b949f29b801ed4f00051c2055d59a0862a9a7`.
  Applied: 13 instructions, catalog, map; baseline rebuilt to 9 donors / 1,252
  files; corpus 3,203; catalog revision 7,213; map revision 5,667.

* **D49 technical-documentation tags accepted:** `catalog.json` gains the
  `document-type-fit`, `document-voice`, `document-words`, `document-structure`,
  `procedure-steps`, `reference-completeness`, `changelog-structure` and
  `documentation-audit` patterns for `technical-documentation`, reusing the
  existing `write-technical-prose` capability. Catalog revision 7,200. The tags
  are metadata only and do not admit any source. This is H2 source admission;
  structured applicability under the H2 v2 contract remains pending.

* **H2 h2-1 release-it source admitted:** 10 `InstructionSpec` drafts from the
  h2-1 D18 aggregation (10 admitted / 1 merge / 3 reject / 0 unresolved; spec
  manifest
  `14e3d60079230470ca249dec68766ade7acd32bfa47fb3b4a18be0106d530540`).
  Rejected units are the framework heading, Further Reading and About the
  Author; u1 merged into u2. D48 added the production-readiness vocabulary and
  reused the existing `graceful-degradation` definition unchanged. Three
  capability exemptions cover score, mistakes and quick diagnostic. Packet
  SHA-256
  `1ebac653560ef53bf47d11c9674e9457f6440386c96f666dca4cb7777e508210`;
  committee SHA-256
  `6b07ef04368194241fe32712838b4c645a71d22dd0497460e7f6d65488c508b7`;
  reviewed plan SHA-256
  `8e7171a7463c5a4c077554c05e669c53c8eeefcf01457277a6f69870395f1c36`;
  applied plan SHA-256
  `f845eefdfd0402092575e01d187c77d243532abb3b72906e1bdfa5c38da8b6d7`.
  This is **H2 source admission**; structured applicability under the H2 v2
  contract remains pending. Rights are `VPSourceAttribution/v1` with
  `rightsLineage: HOLD`. All three D18 protocols and the plan review ran on
  Devin `swe-2-flash-medium`; review returned READY 0/0/0. Apply returned
  `applied` with all 12 targets observed as `intended`; receipt
  `3b4a0c6132bc6013a218025127f7f5d0af00edb5bb5e61543a05ba69a9b03b23`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,251
  files; corpus 3,190; catalog revision 7,192; map revision 5,654.

* **D48 production-readiness tags accepted:** `catalog.json` gains the
  `design-production-readiness` capability and the `stability-anti-pattern`,
  `stability-pattern`, `capacity-model`, `release-decoupling`,
  `observability-first` and `chaos-safety` patterns for `release-it`; the
  existing `graceful-degradation` definition is reused unchanged. Catalog
  revision 7,182. The tags are metadata only and do not admit any source. This
  is H2 source admission; structured applicability under the H2 v2 contract
  remains pending.

* **H1 next-22 grow-website applied:** 16 `InstructionSpec` drafts from the
  next-22 D18 aggregation (16 accept / 1 reject / 0 merge / 0 unresolved; spec
  manifest
  `7da0e528c84658d7c454af510c9ad7630043ecf5a94fe593da27b839f782baec`).
  Rejected unit is the Phases heading. D45 added the website-growth vocabulary;
  four exemptions (1 capability + 3 pattern) cover the mistake list, journey
  map, optional-phase list and closure instruction. The plan review removed
  `scorecard-tiers`, restored the phase-confirmation verifier and aligned
  `delegation.json` with the actual Devin reviewers. D46 records the reviewer
  substitution. Packet SHA-256
  `a7b9c78b426c00691a80d73430a28c349380c619005282ef3b7c3790d16943c1`;
  committee SHA-256
  `961d9bc744d1e8dae245e69c8b968c433b737317de6718b06015c027ea9e01a7`;
  reviewed plan SHA-256
  `a4d79e0c940e8fdd2fdcd4093202a89f8bb7694728dcfa79d9706c6d498ab0bf`;
  applied plan SHA-256
  `b14728fce344d425a04e6a7b28598c0bfd7281dd1e2889bd0d206a03626d52f2`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. All three D18
  protocols and the plan review ran on Devin `swe-2-flash-medium`; the review
  returned READY 0/0/0. Apply returned `applied` with all 18 targets observed as
  `intended`; receipt
  `4727482256228373e3b1820726953333c37f5fc49b38f0318d889383ada2673d`.
  Applied: 16 instructions, catalog, map; baseline rebuilt to 9 donors / 1,250
  files; corpus 3,180; catalog revision 7,175; map revision 5,644.

* **D46 Devin reviewer substitution accepted:** remaining H1 plan reviews and
  D18 protocols run on Devin `swe-2-flash-medium` (mode `ask` for read-only,
  `accept-edits` only to write the protocol result). Aggregation records the
  actual reviewer and model; D18 rules are unchanged and prior Luna reviews are
  not relabelled. `swe2flash` is not a model ID.

* **D45 website-growth tags accepted:** `catalog.json` gains the
  `design-website-growth` capability and the `traffic-conversion` pattern for
  `grow-website`. Catalog revision 7,159. The tags are metadata only and do not
  admit any source.

* **H1 next-21 grow-business applied:** 18 `InstructionSpec` drafts from the
  next-21 D18 aggregation (18 accept / 0 reject / 0 merge / 0 unresolved; spec
  manifest
  `a53aef8e5978f145bf14cf2f650a2d77f78014949aef5fa1ce3a342086f8678d`).
  D44 added the growth-engine vocabulary; four exemptions (1 capability + 3
  pattern) cover the mistake list, optional-phase list, phases instruction and
  closure instruction. One review round removed six unsupported tags and
  corrected the selection wording; D44's Application paragraph was then aligned
  to the final tag set. Packet SHA-256
  `5b036ec38773052e30841b49856b39c6f89343257bd2eb99e9e98f374e38200a`;
  committee SHA-256
  `4047fb8fb86dbf5adcb3dd735b4188e16485e213df76b272f0b3fbf244a777c0`;
  reviewed plan SHA-256
  `84b16aa81fd49b6e7917bb099d14d37d71c0bfd285962f3dca071c3cbfd100c8`;
  applied plan SHA-256
  `025a196d1854ae36aae2270e054bb46731c10dc08dcaa5699e871a4dac02c562`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. The plan
  review ran on Devin `swe-2-flash-medium` (mode `ask`) per the current owner
  instruction; it returned READY 0/0/0. Apply returned `applied` with all 20
  targets observed as `intended`; receipt
  `ac55b2844da5335fabf1032dfa4e808455cbc53650cf8bf3a7d5b2173195056a`.
  Applied: 18 instructions, catalog, map; baseline rebuilt to 9 donors / 1,249
  files; corpus 3,164; catalog revision 7,157; map revision 5,628.

* **D44 growth-engine tags accepted:** `catalog.json` gains the
  `build-growth-engine` capability and the `growth-engine-sequence` and
  `marketing-machine` patterns for `grow-business`. Catalog revision 7,139. The
  tags are metadata only and do not admit any source.

* **H1 next-20 grow-app applied:** 16 `InstructionSpec` drafts from the next-20
  D18 aggregation (2 accept / 14 amend / 1 reject / 0 merge / 0 unresolved;
  spec manifest
  `53c37706c3f7b5a87b8958b0251fcd62e1a69ac0dfc5b7bf424123c4fee39ca9`).
  Rejected unit is the Phases heading. D43 added the app-retention vocabulary;
  four exemptions (1 capability + 3 pattern) cover the mistake list, journey
  map, optional-phase list and closure instruction. One review round removed
  `retention-before-acquisition` from apply and complete,
  `manipulation-matrix` from complete, and narrowed `stickiness-stage`. Packet
  SHA-256
  `0675bac122daf476c34b2fa57385cd4cfbdb4fd451b99e1a0838d5b0b94e43e2`;
  committee SHA-256
  `5d5911f80630208d3a530fbb45b6432edfd214367a5cd4e3f5ba75952c4090da`;
  reviewed plan SHA-256
  `3b70c1209e947a1d1934adb931c161c155952235d2c372d5b0d03f42663c0bc0`;
  applied plan SHA-256
  `9026e7ea12311bace0a846b5b9e826c09a1a9b14e067522c9c9ffef03f9444d3`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0; apply returned `applied` with all 18
  targets observed as `intended`; receipt
  `ea732888dd8365af5f4509a9c4cdb43e9af778f0ea71929875e4a1a890e6cf2c`.
  Applied: 16 instructions, catalog, map; baseline rebuilt to 9 donors / 1,248
  files; corpus 3,146; catalog revision 7,136; map revision 5,610.

* **D43 app-retention tags accepted:** `catalog.json` gains the
  `design-retention-engine` capability and the `retention-before-acquisition`,
  `opportunity-tree`, `outcome-over-output`, `empowered-product-team`,
  `stickiness-stage`, `microinteraction-feedback` and `manipulation-matrix`
  patterns for `grow-app`. Catalog revision 7,120. The tags are metadata only
  and do not admit any source.

* **H1 next-19 negotiation applied:** 15 `InstructionSpec` drafts from the
  next-19 D18 aggregation (13 accept / 2 amend / 4 reject / 0 merge / 0
  unresolved; spec manifest
  `ab9ff0570414bbdaa7c409eb379460f3b3cda3ae5775b7d91e452d5e23ee4165`).
  Rejected units are the title, Framework heading, Further Reading and About the
  Author. D42 added the negotiation vocabulary; five exemptions (3 capability +
  2 pattern) cover score, mistakes, quick diagnostic and both dimensions of the
  core instruction. Two source ambiguities were preserved without invention; the
  benchmark receipt uses an absolute catalog path and was rerun at 5/5. Packet
  SHA-256
  `4f0473f4156310388180748c3b29e3e07f85b199e568830a6fc261ffc148cd98`;
  committee SHA-256
  `8ac620898a2755daf08cca0814822d3c04ba5c64a6c95629ab8579d8f45ae13c`;
  reviewed plan SHA-256
  `d3d2b6c8b8e716d0243974d16cd53d6372c654a27e84ef34eb3d8971a489a3b8`;
  applied plan SHA-256
  `117c9f030e9cbb4e40270ad44688396ea09ebead14b4a82efc56b74cf7c39bd9`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0 after three tag/evidence rounds; apply
  returned `applied` with all 17 targets observed as `intended`; receipt
  `5f1c19395df1583fa10a3b3d4ca6bbe6f8439383281aae84701a4c50fecac333`.
  Applied: 15 instructions, catalog, map; baseline rebuilt to 9 donors / 1,247
  files; corpus 3,130; catalog revision 7,112; map revision 5,594.

* **D42 negotiation tags accepted:** `catalog.json` gains the
  `negotiate-agreements` capability and the `tactical-empathy`,
  `mirroring-words`, `emotion-labeling`, `calibrated-question`,
  `accusation-audit`, `thats-right`, `ackerman-bargaining`, `black-swan`,
  `stalled-negotiation`, `negotiation-style` and `negotiation-voice` patterns
  for `negotiation`. Catalog revision 7,097. The tags are metadata only and do
  not admit any source.

* **H1 next-18 create-business applied:** 18 `InstructionSpec` drafts from the
  next-18 D18 aggregation (18 accept / 1 reject / 0 merge / 0 unresolved; spec
  manifest
  `1a720fda6ed23c15695dc2095843fee43c6dafc7e67662f32cf8b486ad2cb5e9`).
  Rejected unit is the Phases heading. D41 added the business-creation
  vocabulary; two exemptions (1 capability + 1 pattern) cover the mistake list
  and the journey-map instruction. One tag round removed `resumable-journey`
  from the journey map. Packet SHA-256
  `4fe3594a4c62ee334e14b18e4391e490eac1f3a665b7ece50e2c0dc2fac10400`;
  committee SHA-256
  `a1261ce9d09794f5f76b42b9df158b761a4a01c2e33ea8a4cfed71286e9b335a`;
  reviewed plan SHA-256
  `bfc284e23cdc5ebe04b35736624f648952e4ca814ac30a71299b0ac1208a0164`;
  applied plan SHA-256
  `ef79c7e464cb58ec761093fc5f687cd81bd01bbf720f9ed93df531d85298d66e`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0; apply returned `applied` with all 20
  targets observed as `intended`; receipt
  `88ea7f923912f11c257e94145b6766ef9cd56785c16bfda85c96b8d759df6023`.
  Applied: 18 instructions, catalog, map; baseline rebuilt to 9 donors / 1,246
  files; corpus 3,115; catalog revision 7,085; map revision 5,579.

* **D41 business-creation tags accepted:** `catalog.json` gains the
  `build-validated-business` capability and the `business-creation-sequence`,
  `job-to-be-done`, `customer-interview-evidence`, `design-sprint-test`,
  `minimum-viable-product`, `strategy-kernel`, `blue-ocean-err`,
  `market-positioning` and `beachhead-segment` patterns for `create-business`.
  Catalog revision 7,067. The tags are metadata only and do not admit any
  source.

* **H1 next-17 hundred-million-offers applied:** 14 `InstructionSpec` drafts
  from the next-17 D18 aggregation (14 amend / 3 reject / 0 merge / 0
  unresolved; spec manifest
  `05bfc8dfc27ebafc00e75c79efe5a9a9ffad01f1ee0ced4af200529275efeff7`).
  Rejected units are the framework heading, Further Reading and About the
  Author. D40 added the Grand Slam Offer vocabulary; five exemptions (4
  capability + 1 pattern) cover score, mistakes, quick diagnostic and the
  framework-scope instruction. Three source ambiguities were preserved without
  invention; two tag rounds narrowed `category-of-one`, `grand-slam-offer` and
  the apply/core verifiers. Packet SHA-256
  `0bb461ac7b18338b4dbfe33f215059f5f7453612c0d090c882538b1415d062cf`;
  committee SHA-256
  `b8efc3ace8f0c01aed143e46c4d05552fd03bf7614422f22aa17c0db201c38f7`;
  reviewed plan SHA-256
  `dce6bf39fb0e8a4664fcc2d2753614a350209a5769a754a35b70d944f444e6c7`;
  applied plan SHA-256
  `0014b8511048e88fd1399562f13561f70830ccedd84c1e839349f10d6b0727ec`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0; apply returned `applied` with all 16
  targets observed as `intended`; receipt
  `8650c00fa02007e42154be1512870886e637fee926b7aa9418dbf62d199bc415`.
  Applied: 14 instructions, catalog, map; baseline rebuilt to 9 donors / 1,245
  files; corpus 3,097; catalog revision 7,057; map revision 5,561.

* **D40 Grand Slam Offer tags accepted:** `catalog.json` gains the
  `design-grand-slam-offer` capability and the `grand-slam-offer`,
  `category-of-one`, `starving-crowd`, `value-based-pricing`, `bonus-stacking`,
  `ethical-scarcity`, `magic-name`, `trim-and-stack` and
  `offer-creation-sequence` patterns for `hundred-million-offers`. Catalog
  revision 7,043. The tags are metadata only and do not admit any source.

* **H1 next-16 monetizing-innovation applied:** 11 `InstructionSpec` drafts
  from the next-16 D18 aggregation (11 accept / 4 reject / 0 merge / 0
  unresolved; spec manifest
  `4d01ffda1000036d334ffaa7785f9da2eaae5bc12d4c88b18cd031994e7257a3`).
  Rejected units are the Framework heading, Worked Examples, Further Reading
  and About the Authors. D39 added the monetization vocabulary; three
  capability exemptions cover score, mistakes and quick diagnostic. The first
  plan review found `freemium-conversion` and `price-anchor` broader than their
  bodies; they were renamed `freemium-acquisition` and `price-framing` so the
  definitions match. Packet SHA-256
  `d9935891c805f4e02e50f7a1ca71501412fd9f989828d5a425a0b946a76ba89c`;
  committee SHA-256
  `64c68b20019fa43017e2bb870384f9a8f6ad3f06a42102b61a0c580a020bc9f8`;
  reviewed plan SHA-256
  `12119866e06cd8460ba66cfabfcc2b76028d8a2f07eab51e5eec78814210d8fe`;
  applied plan SHA-256
  `2f633529e24c564fe9b19bb9e50acdaa555b26b844bd5dc357ae7befe3f33826`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0 after one retag round; apply returned
  `applied` with all 13 targets observed as `intended`; receipt
  `13ddb5dcade988c27fface2e675c9d2f71a5ce2e2e0e60cc4615427cabdd9c8f`.
  Applied: 11 instructions, catalog, map; baseline rebuilt to 9 donors / 1,244
  files; corpus 3,083; catalog revision 7,033; map revision 5,547.

* **D39 monetization tags accepted:** `catalog.json` gains the
  `design-monetization` capability and the `price-before-product`,
  `wtp-research`, `monetization-failure`, `wtp-segmentation`,
  `leader-filler-killer`, `good-better-best`, `price-metric`,
  `freemium-conversion`, `price-anchor` and `launch-price-trigger` patterns for
  `monetizing-innovation`. Catalog revision 7,022. The tags are metadata only
  and do not admit any source.

* **H1 next-15 conversion-optimization applied:** 16 `InstructionSpec` drafts
  from the next-15 D18 aggregation (16 amend / 0 reject / 0 merge / 0
  unresolved; spec manifest
  `0af8f37caa6c9f18f9d26e7cad398dbad9e135605a37231245ad296bb46ed3ea`).
  All three protocols agreed on every unit. D38 added the
  conversion-journey vocabulary; one capability exemption covers the mistake
  list. Packet SHA-256
  `45d7bc818cd5f343919aaedbfd3fafde10904a7c2c39fd07e3e4209fc674b621`;
  committee SHA-256
  `88abeb103a58b2a07c07eb816b897497271786d931e7cd516f795ca0aa265145`;
  reviewed plan SHA-256
  `159df74d5d0e05b8dfa46eb0478ab8f5dc27b180007479d5aa141e60f14a6cf1`;
  applied plan SHA-256
  `75d4a6ada79bd4a01a746568b372d0d5f279d5f6b292686793d324a0d53d5e03`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0; apply returned `applied` with all 18
  targets observed as `intended`; receipt
  `672cd9b96ed3c2ceea47d343f65e76d3c6ac8157cb1f4730ece80eb3a1d28995`.
  Applied: 16 instructions, catalog, map; baseline rebuilt to 9 donors / 1,243
  files; corpus 3,072; catalog revision 7,011; map revision 5,536.

* **D38 conversion-journey tags accepted:** `catalog.json` gains the
  `run-conversion-journey` capability and the `conversion-sequence`,
  `resumable-journey`, `phase-gate`, `leak-diagnosis`, `one-metric`,
  `voice-of-customer`, `value-equation`, `risk-reversal`, `form-friction`,
  `experiment-precommit` and `journey-loop` patterns for
  `conversion-optimization`. Catalog revision 6,995. The tags are metadata only
  and do not admit any source.

* **H1 next-14 improve-retention applied:** 20 `InstructionSpec` drafts from
  the next-14 D18 aggregation (3 accept / 17 amend / 2 reject / 2 merge / 0
  unresolved; spec manifest
  `cb648f748f10fd8f10fbe927ba27c56b13ce4c09e38abe151a519225dc4f947f`).
  Rejected units are Further Reading and About the Author; The Three Elements
  and the Action Line heading were merged into their owning units. D37 added
  the behavior-change vocabulary; eight exemptions (3 capability + 5 pattern)
  cover score, mistakes, quick diagnostic, the framework scope, natural
  scaling, two individual process steps and the optimize body. The source's
  missing score bands 4 and 7-8 were retained as a gap, not invented. Packet
  SHA-256
  `11115a664892541604989576956f33e14141b76e568698b1d52bb111eb8c70f6`;
  committee SHA-256
  `b5b878b4e8ab2f46a413d72e6cad699c98c5785c8cc804959ac0d9ef1610b050`;
  reviewed plan SHA-256
  `476210f060a6e2569518885ca8f3a0571ab2a2ebc6c49bfe684dd8e8a18c206b`;
  applied plan SHA-256
  `9c22732237206bbe13774300264a169247ac953dc51c6edf52c937107463331e`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0 after two tag-fix rounds; apply
  returned `applied` with all 22 targets observed as `intended`; receipt
  `dc0df09e1075521c28a0dcfc0d7081b86ae41286d2faa826e49c8d75ab7fb8b6`.
  Applied: 20 instructions, catalog, map; baseline rebuilt to 9 donors / 1,242
  files; corpus 3,056; catalog revision 6,983; map revision 5,520.

* **D37 behavior-change tags accepted:** `catalog.json` gains the
  `design-behavior-change` capability and the `bmap-model`, `action-line`,
  `ability-chain`, `prompt-timing`, `motivation-wave`, `tiny-habit-recipe`,
  `starter-step`, `focus-mapping`, `behavior-design-steps` and
  `retention-diagnostic` patterns for `improve-retention`. Catalog revision
  6,963. The tags are metadata only and do not admit any source.

* **H1 next-13 cold-start-problem applied:** 10 `InstructionSpec` drafts from
  the next-13 D18 aggregation (10 amend / 3 reject / 0 unresolved; spec manifest
  `0f799ecd95f75231b32c27a1b3ebe2b8bb703f477d74fe14c559c7057c40359e`).
  Rejected units are the Framework heading, Further Reading and About the
  Author. D36 added the network-effects vocabulary; five exemptions (3
  capability + 2 pattern) cover score, mistakes, diagnostic and the two
  non-reinforcing analyses. Packet SHA-256
  `5e129fc665620286dee64fed9fcff2263eeb0d3bbddfe600c3ef7c2b9f1721e5`;
  committee SHA-256
  `103c11efb107efb101e8544598c71dab5c0d0c98e374063717f947d16ceca1ac`;
  reviewed plan SHA-256
  `8b6ace00521fc05473d86c7ea08bbe3e47ab11269f9ec8236d0cd9406ef80eb1`;
  applied plan SHA-256
  `5acc1bd232dac150a5cc56dac79a6faddf360f3fb7e360b1f5b96e2e58795641`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0; apply returned `applied` with all 12
  targets observed as `intended`; receipt
  `f3b9004420265124e03e4a35840ceb3f7fa836e320083a82cee025f82d55cb5a`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,241
  files; corpus 3,036; catalog revision 6,952; map revision 5,500.

* **D36 network-effects tags accepted:** `catalog.json` gains the
  `design-network-effects` capability and the `atomic-network`, `hard-side`,
  `network-tipping`, `network-ceiling`, `network-moat` and `network-growth-loop`
  patterns for `cold-start-problem`. Catalog revision 6,942. The tags are
  metadata only and do not admit any source.

* **H1 next-12 scorecard-marketing applied:** 11 `InstructionSpec` drafts from
  the next-12 D18 aggregation (8 accept / 3 amend / 5 reject / 0 unresolved;
  spec manifest
  `19776d5144205c8a3c157d232906941990ec10e1794315246091c1fd2bac1125`).
  Rejected units are the title, the 4-Step System and psychology headings,
  Further Reading and About the Author. D35 added the scorecard funnel
  vocabulary; three capability exemptions cover score, mistakes and diagnostic.
  The staged benchmark receipt is bound in the committee with catalog SHA-256
  `2465930dced58ad9f65877585686213d65e2014653d2434163d239147204c2de`, 5/0.
  Packet SHA-256
  `288b0f82080716bd6c547ee6c3f4f6661ad9d4ee49a7fbcf53aee0f8456f37ff`;
  committee SHA-256
  `9aeb7145abb4aed350be9d1fe860b3e5c386b9bdc265c76bbdec746ca8cd6af1`;
  reviewed plan SHA-256
  `89b75822314301fb5bd77bb8958a0f7014554f8ec286ee9c8494f7aab18f7234`;
  applied plan SHA-256
  `a54e0bc58e7f2b49667462d4d392d199d345deb1abfbd975bb7eac59f66fcaf0`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0; apply returned `applied` with all 13
  targets observed as `intended`; receipt
  `e294b2ad45176d50cf0590a003e74a400548d91e1af32aafd7905e1f043d43f9`.
  Applied: 11 instructions, catalog, map; baseline rebuilt to 9 donors / 1,240
  files; corpus 3,026; catalog revision 6,935; map revision 5,490.

* **D35 scorecard funnel tags accepted:** `catalog.json` gains the
  `design-scorecard-funnel` capability and the `scorecard-hook`,
  `scorecard-questionnaire`, `scorecard-tiers`, `scorecard-nurture` and
  `scorecard-benchmark` patterns for `scorecard-marketing`. Catalog revision
  6,924. The tags are metadata only and do not admit any source.

* **H1 next-11 traction-eos applied:** 16 `InstructionSpec` drafts from the
  next-11 D18 aggregation (16 accept / 2 reject / 0 unresolved; spec manifest
  `cb56cb373816a2e5f1e7c895f7b404b4fa44ec14644bc4605505ea467e850da4`).
  Rejected units are Further Reading and About the Author. D34 added the EOS
  operating-system vocabulary; eight exemptions (4 capability + 4 pattern) cover
  the scored, checklist and no-pattern instructions. The score body states the
  source row-to-band mapping. Packet SHA-256
  `caf8efea8d6a0801a03aee6579fd5a055e518da6749c4a6ac718e9d2f6aab098`;
  committee SHA-256
  `3e5f504408a60ebc35b8b08bbeb714d8e753b7137c41a13b4f622251b89cfe8a`;
  reviewed plan SHA-256
  `d16957469c55efe721f370401aae89da4dc54830ee7f1cf8fda437c4684c071a`;
  applied plan SHA-256
  `fe292fd26b8a769e9622335fe55a21dd036d55c4114929c6812b53d78a1eccf8`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0; apply returned `applied` with all 18
  targets observed as `intended`; receipt
  `77ef4200b9e0114075c27755746d5c96e6c84dc82eb8023e5bb95d0326d88269`.
  Applied: 16 instructions, catalog, map; baseline rebuilt to 9 donors / 1,239
  files; corpus 3,015; catalog revision 6,918; map revision 5,479.

* **D34 EOS operating-system tags accepted:** `catalog.json` gains the
  `run-eos-operating-system` capability and eight EOS patterns for
  `traction-eos`. Catalog revision 6,902. The tags are metadata only and do not
  admit any source.

* **H1 next-10 high-output-management applied:** 10 `InstructionSpec` drafts
  from the next-10 D18 aggregation (10 accept / 1 merge / 3 reject / 0
  unresolved; spec manifest
  `90bdd5a9c291e06aa44b35eabbcabd93734d52b38b5639bd3aabfb14c46ddd0c`).
  `u1` merged into `u2`; rejected units are the Framework heading, Further
  Reading and About the Author. D33 added the managerial-system vocabulary;
  three capability exemptions cover score, common-mistakes and diagnostic. The
  staged benchmark receipt is bound in the committee with catalog SHA-256
  `a77ed9584cdddbd6eec3072638d8b9a1654752e7d45eed3cc7e6cdb1e0e76483`, 5/0.
  Packet SHA-256
  `bb07d3d93e83bdff17addd3dc5994af4f8533a82d0adf2026b2a6e5a147fbc05`;
  committee SHA-256
  `18fd991d49ee09a10883d29c495ca8bee32bcf677dbd03ff2ca57e925f331a35`;
  reviewed plan SHA-256
  `2786417181f17891dbcfd4f0fbc75165eaec3b4496a513d9063139d5a31ad121`;
  applied plan SHA-256
  `23f3650b7e3bcfd9b0ada2f5be2ec690c9fa5dec68800b832cb6a6946af70ebc`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0; apply returned `applied` with all 12
  targets observed as `intended`; receipt
  `43433efd20ddcd4698a349715f582f97545d5dbb36013569f9cc436a651c760f`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,238
  files; corpus 2,999; catalog revision 6,893; map revision 5,463.

* **D33 managerial system tags accepted:** `catalog.json` gains the
  `design-managerial-system` capability and the `managerial-leverage`,
  `output-indicator`, `production-line-management`, `task-relevant-maturity`,
  `decision-roles`, `meeting-cadence` and `okr-stretch` patterns for
  `high-output-management`. Catalog revision 6,883. The tags are metadata only
  and do not admit any source.

* **H1 next-9 drive-motivation applied:** 14 `InstructionSpec` drafts from the
  next-9 D18 aggregation (14 accept / 4 reject / 0 unresolved; spec manifest
  `ba2b8e8cf599ff52dfac7bc53a1465fdc9738bba6ef3b877a2a08891dde2c0e3`).
  Rejected units are the Motivation 1.0/2.0/3.0 and AMP Applied headings,
  Further Reading and About the Author. D32 added the intrinsic-motivation
  vocabulary; three capability exemptions cover score, common-mistakes and
  diagnostic. The staged benchmark receipt is bound in the committee with
  catalog SHA-256
  `d3b5797c44570e42b469b4e5575e3830a34d9f44a0da307b99651b1f70de7a51`, 5/0.
  Packet SHA-256
  `af4d6b82f0df58f5f21821d09d154f5f448f6e03133019eb7fbb7c17d8445b19`;
  committee SHA-256
  `b19c7527f6f2fb15bd5478224ee2cab0f7c89421ae1ee228c017ba4be3b35f4a`;
  reviewed plan SHA-256
  `b8c396d0aab52b193b2d258b23b8d0d5645a831b8a1ce3b20d0d514da7ddf322`;
  applied plan SHA-256
  `b236a9e043d02d08631832b1ea14402a76b08d6152b3b261a73b50c647be8633`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0/0/0; apply returned `applied` with all 16
  targets observed as `intended`; receipt
  `0bd77afac62c7d559837cd4091e54ff8afea5fbcd7b23785dd650385cabc8690`.
  Applied: 14 instructions, catalog, map; baseline rebuilt to 9 donors / 1,237
  files; corpus 2,989; catalog revision 6,874; map revision 5,453.

* **D32 intrinsic motivation tags accepted:** `catalog.json` gains the
  `design-intrinsic-motivation` capability and the `intrinsic-motivation`,
  `autonomy-support`, `mastery-path`, `purpose-connection`, `now-that-reward`
  and `gamification-ethics` patterns for `drive-motivation`. Catalog revision
  6,860. The tags are metadata only and do not admit any source.

* **H1 next-8 hooked-ux applied:** 19 `InstructionSpec` drafts from the next-8
  D18 aggregation (19 amend / 4 reject / 0 unresolved; spec manifest
  `1cca55b1c202738bf54193c12f39aca2b70f6967383968d2cc315efd68d4aa06`).
  Rejected units are The Four Phases and Manipulation Matrix parent headings,
  Further Reading and About the Author. D30 added the habit-loop vocabulary and
  D31 the regulatory-watch pattern; 19 explicit capability/pattern exemptions
  cover phases, assessments and checklists with no fitting capability. The
  staged benchmark receipt is bound in the committee with catalog SHA-256
  `87fb4d6d5e36cf0b1d5a0201f3f24b9a143ab37cbaf70543d85b0594921eaeb2`, 5/0.
  Packet SHA-256
  `dbeecafe669ae568ab6808a1d0fabadec59e5b4252c3228ba2f6f8e91fce7109`;
  committee SHA-256
  `0010760a84d892ca99060f6cd511b71985e41c4c4127f039ff3778cbdba6a2c2`;
  reviewed plan SHA-256
  `7185f8742396afe52456c12d8cf61a56a72e233e9ce486dca702f03012802989`;
  applied plan SHA-256
  `2daa2d2de2d81160512d51ea9e753b5fe40a73dc8eb22634479018814ba261c6`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0 Critical / 0 Important / 0 Minor; apply
  returned `applied` with all 21 targets observed as `intended`; receipt
  `cde277b4da5fd73968b18f6cbc30421ccfe3dc325efeb765ec1bee086f0077ff`.
  Applied: 19 instructions, catalog, map; baseline rebuilt to 9 donors / 1,236
  files; corpus 2,975; catalog revision 6,853; map revision 5,439.

* **D31 regulatory watch tag accepted:** `catalog.json` gains the
  `regulatory-watch` pattern for the `hooked-ux` regulatory monitoring
  instruction. `habit-ethics` describes ethics review, not regulatory watching.
  Catalog revision 6,833. The tag is metadata only and does not admit any source.

* **D30 habit-loop tags accepted:** `catalog.json` gains the
  `design-habit-loop` capability and the `habit-loop`, `variable-reward`,
  `internal-trigger`, `habit-ethics`, `onboarding-hook` and `friction-reduction`
  patterns for the `hooked-ux` batch. Catalog revision 6,832. The tags are
  metadata only and do not admit any source.

* **H1 next-7 design-sprint applied:** 26 `InstructionSpec` drafts from the
  next-7 D18 aggregation (26 accept / 3 reject / 0 unresolved; spec manifest
  `97dc55d3960eff6527a2afd496126bc421ca4888ccf08fab5914bf36f03eba79`).
  Rejected units are the title/frontmatter, Further Reading and About the Author.
  D29 added `generate-divergent-sketches` and `divergent-sketching` for the
  Tuesday sketching steps; the other specs use existing planning, research,
  discussion and verification tags. The Monday locator covers L46-L67. Packet
  SHA-256
  `9e15adb35d707be7fea2c6f7cd14d7babc4461eeecacb5ab4d292711c4d937ac`;
  committee SHA-256
  `42c14c616911854bde29c866aa22a80c8e26bfec38aeba33c259dc225d05d9f6`;
  reviewed plan SHA-256
  `8a549448e1f4daaf599f5bb3393b99a183d0509a85ab0070780b267db329472c`;
  applied plan SHA-256
  `18a377a014d0fa876cb576aacf2b9266ef750ba711949b51521c8c80ba0ef728`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0 Critical / 0 Important / 0 Minor; apply
  returned `applied` with all 28 targets observed as `intended`; receipt
  `3414e8c2096efc4f5bf48ed52e1a8b90b680500e80b6e197bf97932875074562`.
  Applied: 26 instructions, catalog, map; baseline rebuilt to 9 donors / 1,235
  files; corpus 2,956; catalog revision 6,825; map revision 5,420.

* **D29 divergent sketching tags accepted:** `catalog.json` gains the
  `generate-divergent-sketches` capability and the `divergent-sketching` pattern
  for the `design-sprint` Tuesday instructions. `generate-idea-variations`
  requires comparison before choice, which those bodies do not contain. Catalog
  revision 6,799. The tags are metadata only and do not admit any source.

* **H1 next-6 predictable-revenue applied:** 22 `InstructionSpec` drafts from
  the next-6 D18 aggregation (22 accept / 5 reject / 0 unresolved; spec manifest
  `430830efbc2ba8d1753c35b4a7270d0464bb6f6b9255800625b7a30d862e6f0a`).
  Rejected units are the title, two parent headings, Further Reading and About
  the Author. D26 added the sales-motion vocabulary, D27 the lead-mix,
  follow-up, ANUM and ICP patterns, and D28 the sales-metric cadence tags; the
  two instructions without a fitting capability carry explicit
  `tag_exemptions`. The lead-types meaning was corrected to distinguish low cost
  from slow generation. Packet SHA-256
  `c00d46da04ad634cc2e1eb8cf9e2425990e45e71dac61264d903a02d4929f56a`;
  committee SHA-256
  `c19954ae738aac1c7331df2ede8f29c7e07899cb0e66fc4e53cb74ba04f1095f`;
  reviewed plan SHA-256
  `49d1a0dfa76e21a41b451a5bdcd1a4cb1bd6d82fc98e4e64e06a018c65d86f86`;
  applied plan SHA-256
  `04484ce2a3ee4a141c5785209a893baad31765d9663e13f67335b6e2492f0523`.
  Rights are `VPSourceAttribution/v1` with `rightsLineage: HOLD`. T3
  Codex/Luna review returned READY 0 Critical / 0 Important / 0 Minor; apply
  returned `applied` with all 24 targets observed as `intended`; receipt
  `09a6b4056f78b1c75844c40e22150d7fe8b6fe83773ff760291a46d4b0fa3659`.
  Applied: 22 instructions, catalog, map; baseline rebuilt to 9 donors / 1,234
  files; corpus 2,930; catalog revision 6,797; map revision 5,394.

* **D28 sales metric cadence tags accepted:** `catalog.json` gains the
  `run-sales-metrics` capability and the `sales-metric-cadence` pattern for the
  `predictable-revenue` leading, lagging and efficiency instructions. Catalog
  revision 6,775. The tags are metadata only and do not admit any source.

* **D27 sales qualification tags accepted:** `catalog.json` gains
  `lead-type-mix`, `follow-up-cadence`, `sales-qualification` and
  `ideal-customer-profile` for the `predictable-revenue` batch. The existing
  channel, nurture, conversion, lifetime and avatar patterns required content
  the instruction bodies do not contain. Catalog revision 6,773. The tags are
  metadata only and do not admit any source.

* **D26 sales process tags accepted:** `catalog.json` gains the
  `design-sales-motion` capability and the `sales-role-specialization`,
  `outbound-prospecting` and `pipeline-math` patterns for the
  `predictable-revenue` batch. The existing business patterns covered marketing
  and persuasion, not sales-role design or outbound pipeline generation. Catalog
  revision 6,769. The tags are metadata only and do not admit any source.

* **H1 next-5 cro-methodology and contagious applied:** 27 `InstructionSpec`
  drafts from the next-5 D18 aggregation. `cro-methodology` contributed 11
  instructions (11 amend / 3 reject / 0 unresolved; spec manifest
  `485ff992b4d9be598db99982ae468977d9b9ecd312cfeb79461c042c616a330b`;
  packet `67453f14b43461c6c09e733ffee0e08ecc4a396afd6ae4aacfd67d213b56887e`;
  committee `2e1d63e3f8bbe137a5bc707997c0528c8bd1da7384bca85ddb328fa39ebee0f3`;
  reviewed plan `44a2fee6c7400ca58396faa91305dc366eef00c310740fb03b8f7951e34f0653`;
  applied plan `b41851e7692050ab2eaac90502a7de5bd2a29a70edf418967710d0341781227b`;
  apply receipt `9c2b1ccc4084bfc1ca03ab1343d01f9b4f9106f30c27428e1a919067491a3029`).
  `contagious` contributed 16 instructions (16 amend / 3 reject / 0 unresolved;
  spec manifest
  `2d29115305d6daf798a4383fa4a41d5a8d32fe207e10ee014d7ca91af22e6704`;
  packet `3382d6a031452dbf005155a652b57b95f7d44f9222f7deea493d28ed259fd633`;
  committee `85ef5f283bafeeec4476b1fe9987c16aeb278d00110491ab86c876731cbdc9bf`;
  reviewed plan `8ac2b6f642c32b777b0e3ea7e66b67056b03e41e0394521718f33ee074130754`;
  applied plan `493cc36ab634c6fcce8c7f0f0ddb586e3946fe60cee07fa177a3bbebbf4d73da`;
  apply receipt `08f531a479b3d080fc126138daa3bf46b73fd0f07355eec124275add847cb84f`).
  D23 added conversion proof/objection tags, D24 word-of-mouth patterns and D25
  the `design-shareability` capability. The first reviews found tag and plan
  path defects; all were fixed and both plans re-reviewed READY 0/0/0.
  The retrieval benchmark now accepts `VP_RETRIEVAL_CATALOG` and passed 5/5
  against each staged catalog. Rights are `VPSourceAttribution/v1` with
  `rightsLineage: HOLD`. Applied: 27 instructions, catalog, map; baseline
  rebuilt to 9 donors / 1,233 files; corpus 2,908; catalog revision 6,765; map
  revision 5,372.

* **D25 shareability capability accepted:** `catalog.json` gains the
  `design-shareability` capability for the `contagious` batch. The STEPPS
  instructions direct business sharing work, and `write-technical-prose` did not
  describe it. Catalog revision 6,738. The tag is metadata only and does not
  admit any source.

* **D24 word-of-mouth tags accepted:** `catalog.json` gains the
  `word-of-mouth-shareability` and `shareability-fit` patterns for the
  `contagious` batch. STEPPS is a distinct word-of-mouth framework, and the
  launch/content/feature tables match drivers to an artifact type; the existing
  message, marketing and referral tags did not fit. Catalog revision 6,737. The
  tags are metadata only and do not admit any source.

* **D23 conversion proof tags accepted:** `catalog.json` gains the
  `assemble-persuasion-proof` capability and the `proof-inventory` and
  `objection-handling` patterns for the `cro-methodology` batch. The definitions
  cover verifiable proof assets and researched objection counters; the existing
  prose, message and persuasion tags did not. Catalog revision 6,735. The tags
  are metadata only and do not admit any source.

## 2026-11-03

* **H1 next-4 lean-analytics applied:** 10 `InstructionSpec` drafts from the
  next-4 D18 aggregation (spec manifest SHA-256
  `5da7c271ced30ac999f5a23c05f2f8241111f069247647a4dd23a5eda8f0de44`).
  The batch was captured and mechanically decomposed, reviewed by three blind
  protocols (V3 Delphi, V2 Adversarial, V4 Party chat), and aggregated as
  10 amend / 3 reject / 0 unresolved. Rejected units are the Framework parent
  heading, Further Reading and About the Authors. Every provenance entry carries
  the content-relative source path `skills/lean-analytics/SKILL.md`, the source
  SHA-256 `ed66ef399bdfeb2ab56583940b47d58b516162826bb81a40d121c9a17c0c8006`
  and the full supporting per-unit locator. The first review found that the
  apply locator omitted the frontmatter span; it was widened to `#L1-L13` and
  the plan re-reviewed READY. Packet SHA-256
  `849b924bf208e062ece17b2257d01c0f159a44bddf41f2d57dd1dab3bf5102a0`;
  committee SHA-256
  `f444780937c78e76aa1b4d613ee6b62838216a533f59bc5e84fbc689992f0b15`;
  reviewed plan SHA-256
  `ea1264c579dbae538aa74df4db9edaef58ab22a5f17b712aa8a23836d7fd55a3`;
  applied plan SHA-256
  `265a7cd83fc2302f8611d669a28776d3815fe1d205458ca5f0238b28c15d050f`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna re-review returned READY 0 Critical / 0 Important /
  0 Minor. Apply returned `applied` with all 12 targets observed as `intended`;
  apply receipt SHA-256
  `05453e81d413d9731bc1878e46f40cfaac38cbb137addeaae998e38eb653533c`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,231
  files; corpus 2,881; catalog revision 6,732; map revision 5,345.

* **H1 next-3 37signals-way applied:** 10 `InstructionSpec` drafts from the
  next-3 D18 aggregation (spec manifest SHA-256
  `4b1100192350092439d39e65baba22614d38b1a05b2273edb213de43aefdaff7`).
  The batch was captured and mechanically decomposed, reviewed by three blind
  protocols (V3 Delphi, V2 Adversarial, V4 Party chat), and aggregated as
  10 amend / 2 reject / 0 unresolved. Rejected units are Further Reading and
  About the Authors. Every provenance entry carries the content-relative source
  path `skills/37signals-way/SKILL.md`, the source SHA-256
  `b6882f6f197ed4eee0bfe71518f7aa16a2bf30a3bf6446b7738e6f04d39b08b4` and the
  full supporting per-unit locator. D22 added the shaping vocabulary. Packet
  SHA-256
  `642302cf6983f78c935c90a9a04f0b22e10d7a588dcf22801c3b43a456e23e06`;
  committee SHA-256
  `ca298f0c2f700a4bc4aa9d3e4894003ac64231ce81e05c0df3656f334bf5b796`;
  reviewed plan SHA-256
  `a65f3400818d0270cc3e6d337216e278533c3f8b93ca8faaa7ade5311895f39a`;
  applied plan SHA-256
  `77b11a8dafb266cc6de6fa59330a362e650b9280f2232542b603bb049436bad3`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna review returned READY 0 Critical / 0 Important /
  0 Minor. The first apply exposed a retrieval-benchmark regression from the
  original capability name; the tag was renamed to `bound-product-pitch`, the
  plan was re-reviewed READY, and the final apply returned `applied` with all
  12 targets observed as `intended`; apply receipt SHA-256
  `4f34535c35a0860c45ea258989887e4b8c8272c3ca0469e94afd03c1a7563bf0`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,230
  files; corpus 2,871; catalog revision 6,722; map revision 5,335.

* **D22 product shaping tags accepted:** `catalog.json` gains the
  `bound-product-pitch` capability and the `fixed-time-variable-scope` and
  `opinionated-defaults` patterns. The definitions cover shaping a bounded
  pitch, a fixed time box with variable scope, and product-chosen defaults; no
  existing tag described them. Catalog revision 6,707. The tags are metadata
  only and do not admit any source.

* **H1 next-2 team-topologies applied:** 11 `InstructionSpec` drafts from the
  next-2 D18 aggregation (spec manifest SHA-256
  `97e12cd9daa627c398bf254bfa174cf888aa461845d27eda2c2a3490f0fe2208`).
  The batch was captured and mechanically decomposed, reviewed by three blind
  protocols (V3 Delphi, V2 Adversarial, V4 Party chat), and aggregated as
  11 amend / 3 reject / 0 unresolved. Rejected units are the Framework parent
  heading, Further Reading and About the Authors. Every provenance entry
  carries the content-relative source path
  `skills/team-topologies/SKILL.md`, the source SHA-256
  `b62a65eee8f0fc170f4223540a0ba6f2bf9248db9de028bccce32cdce41060e4` and the
  full supporting per-unit locator. Packet SHA-256
  `3e851db0f7af66c7284be4d898d73edf829392eed88c7393181e8d182890813d`;
  committee SHA-256
  `6c7684e48a684910a9915d4cfcc1fc1528e08f0175f61e96599eb830aaf1b5f7`;
  reviewed plan SHA-256
  `a7685d8a84d61ac208f55d0366c5edf263bfaadd673102c54206a2b45c81d5d0`;
  applied plan SHA-256
  `ff6535d2878e00ab156b546363d449197bf91cdae207b60b38dd91cd577089f8`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. The first plan review returned one Important tag finding; D21
  added the organization-design vocabulary and the re-review returned READY
  0 Critical / 0 Important / 0 Minor. Apply returned `applied` with all 13
  targets observed as `intended`; apply receipt SHA-256
  `ba4a3479b0b2ae37b881e66464dde807699061052ebcd8fa7d7076f93a495451`.
  Applied: 11 instructions, catalog, map; baseline rebuilt to 9 donors / 1,229
  files; corpus 2,861; catalog revision 6,704; map revision 5,325.

* **D21 organization design tags accepted:** `catalog.json` gains the
  `design-team-organization` capability and the `team-topology-design` and
  `internal-platform-product` patterns. The definitions cover organizational
  design, team interaction modes and internal platform product practice; the
  existing code-structure tags did not. Catalog revision 6,693. The tags are
  metadata only and do not admit any source.

* **H1 next-1 clean-architecture applied:** 11 `InstructionSpec` drafts from the
  next-1 D18 aggregation (spec manifest SHA-256
  `fd11e247d2642a1315dd1d729c701e03965ab88763b98aff7dec48173fbdc563`).
  The batch was captured and mechanically decomposed, reviewed by three blind
  protocols (V3 Delphi, V2 Adversarial, V4 Party chat), and aggregated as
  11 amend / 2 reject / 0 unresolved. Every provenance entry carries the
  content-relative source path `skills/clean-architecture/SKILL.md`, the source
  SHA-256 and the full supporting per-unit locator. Packet SHA-256
  `a66bcc7880beb587f01ce9ce827ec36ec7f67046c44080dea9ac487014d6af24`;
  committee SHA-256
  `aa4b287c8930abf3f2841549b6d14d59a214a52573e66d44157a0b316c3cdffc`;
  reviewed plan SHA-256
  `b2505d2643ff1f80612015031a75a87fb07c14b54d83ecf776694581be977fa8`;
  applied plan SHA-256
  `a94311e689acc6562478a0c76cdae534af82fa79248cbad9b60edae3800dda90`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna re-review returned READY 0 Critical / 0 Important /
  0 Minor. Apply returned `applied` with all 13 targets observed as `intended`;
  apply receipt SHA-256
  `94316d07a363ddf02b3138bc9a6a16dfd6a39d44787276945a7fa824ee888df8`.
  Applied: 11 instructions, catalog, map; baseline rebuilt to 9 donors / 1,228
  files; corpus 2,850; catalog revision 6,690; map revision 5,314. This is the
  first batch beyond the 25-file pilot; matched measurement and classification
  remain open.

* **H1 influence-psychology pilot applied:** 13 `InstructionSpec` drafts from the
  influence-psychology panel decisions (spec manifest SHA-256
  `501692f99216dbb3145bd0841d2600c0e07ce65347b6907644d214d1d7e06335`).
  Every provenance entry carries the content-relative source path
  `skills/influence-psychology/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. The score body states the 9–10/7–8/5–6/≤3 bands
  and the ethics cap; the common-mistakes and diagnostic bodies list each
  correction. The packet carries `panel-evidence.json` with the B6 aggregation
  entry; its hash-bound reference is in the committee's per-file
  `check.panelEvidence`. Packet SHA-256
  `fdb0d0aee114aa8389f7fcafb4706777389ff0e5f0fed7f724d62d8ebc5beec7`;
  committee SHA-256
  `55aa21f4d851145500112cf891d5ba1ca2fb6ddf3211275db65da6a35c0b1632`;
  reviewed plan SHA-256
  `336a5f80a00827bff21ece2465e934d2c3c377ba76c5f5081f8049e7b3addde7`;
  applied plan SHA-256
  `0bc95fca12ce305246a61b8747a99629a05be0d986fc8d3f58206e847d29dfbb`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 15 targets observed as
  `intended`; apply receipt SHA-256
  `a517e2006e4c908f1520417b450a234e0484937b3d925de6d91bc58e311944d8`.
  Applied: 13 instructions, catalog, map; baseline rebuilt to 9 donors / 1,227
  files; corpus 2,839; catalog revision 6,679; map revision 5,303. This completes
  the 25-file H1 pilot: 310 instructions from 25 files. Matched measurement,
  classification of the new instructions, H2/H3 and Runtime acceptance remain
  open; this is not H1 closure.

* **H1 made-to-stick pilot applied:** 15 `InstructionSpec` drafts from the
  made-to-stick panel decisions (spec manifest SHA-256
  `d8ba9527c715949b598434fe1ddcf1bc1bc2ed906dc95da91822153259b59528`).
  Every provenance entry carries the content-relative source path
  `skills/made-to-stick/SKILL.md`, the source SHA-256 and the full supporting
  per-unit locator. The score body states the 6–60 bands, lowest traits and
  fixes; the common-mistakes and diagnostic bodies list each correction. The
  packet carries `panel-evidence.json` with the B6 aggregation entry; its
  hash-bound reference is in the committee's per-file `check.panelEvidence`.
  Packet SHA-256
  `301c83558a0607c9d0b9a1b2ef3ef30adea9278b2d0c76031ea877cde73643aa`;
  committee SHA-256
  `fbcb96afebd43e6b3948f8d6461336ac72de15547ba247abb5a1a517e6cccb89`;
  reviewed plan SHA-256
  `cf344566e974193968d56d9cfb3d3038255bb46b6271788c3a916c9c3bef1e9d`;
  applied plan SHA-256
  `055e9d4db6f4d0ab98d2d21da6ac6f35afc306a2e80ce9e96907c8189a1685d2`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 17 targets observed as
  `intended`; apply receipt SHA-256
  `7d6322a17f3b67082b0f3bfc585f8bbb922aeaee97d89f5b74f095904ba2268e`.
  Applied: 15 instructions, catalog, map; baseline rebuilt to 9 donors / 1,226
  files; corpus 2,826; catalog revision 6,666; map revision 5,290. The last
  pilot file (`influence-psychology`) remains unapplied; this is a pilot
  subset, not H1 completion.

* **H1 storybrand-messaging pilot applied:** 14 `InstructionSpec` drafts from the
  storybrand-messaging panel decisions (spec manifest SHA-256
  `11450bbf4519a81433d910c169a3fcd08992228f873ac60f1c147d9fa6612a21`).
  Every provenance entry carries the content-relative source path
  `skills/storybrand-messaging/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. The score body names the 9–10/5–6/≤3 bands and
  requires failed rows; the common-mistakes body lists each correction. The
  packet carries `panel-evidence.json` with the B2 aggregation entry; its
  hash-bound reference is in the committee's per-file `check.panelEvidence`.
  Packet SHA-256
  `52d64fac1dd77b7bba5ee659623a3bd84bc8ba40151f98038493e12606f6c5e8`;
  committee SHA-256
  `d2ef2a2651e17b346822e319b640f2c4c4e159ea23d99cba63e1c6ad20ebae38`;
  reviewed plan SHA-256
  `fb5c59bc8d9af722003f4c3db1db1b896d5a6b47f4c1053780005ce9a27ca454`;
  applied plan SHA-256
  `64c449fddc59b1b400bb419cd022b42a70d3df9b2efecdcbe4915f1e0ebb11b3`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna re-review returned READY 0 Critical / 0 Important /
  0 Minor. Apply returned `applied` with all 16 targets observed as `intended`;
  apply receipt SHA-256
  `8086dc953f370ff4447ea63a6ac249f5738288218bc8d4593a7f17f0219d055c`.
  Applied: 14 instructions, catalog, map; baseline rebuilt to 9 donors / 1,225
  files; corpus 2,811; catalog revision 6,651; map revision 5,275. The other 2
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 one-page-marketing pilot applied:** 15 `InstructionSpec` drafts from the
  one-page-marketing panel decisions (spec manifest SHA-256
  `09dfcafb1665b7259f6b8d933bdc72e22590894cf21d2d37233a2f34143fb27f`).
  Every provenance entry carries the content-relative source path
  `skills/one-page-marketing/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. A focused three-protocol D18 reconsideration of
  u3 returned 3/3 amend; the V2 base now says: apply the six diagnostic
  questions to their six squares, check the referenced nine-square
  template/exercise for the other three, do not invent criteria, and report
  either a defensible score or the unresolved squares. The result is recorded
  in the B5 aggregation, decisions file, panel evidence, committee and
  admission. Packet SHA-256
  `971025236ad6e6915a8a011ca18ad7a48b4a0ca266f7da8fa1cae8f6caa80957`;
  committee SHA-256
  `ca1ee7e15af5282ac971de73ed4728eb00664a56a3d1eadd8e33db12f6c601bb`;
  reviewed plan SHA-256
  `a869d15849e71f98179a0088adfecff10021a6756f7d59511c0671c50ba72c6e`;
  applied plan SHA-256
  `ddd57b3dfec87cd4dc3978822b6d8cf099b9fbd5dbfb0b88d28b67a0092ec8ca`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna re-review returned READY 0 Critical / 0 Important /
  0 Minor. Apply returned `applied` with all 17 targets observed as `intended`;
  apply receipt SHA-256
  `1bebcd15bf0b0c5e5a7e91a93e904f62c68781981772ab7ae0ba85525d0d4aee`.
  Applied: 15 instructions, catalog, map; baseline rebuilt to 9 donors / 1,224
  files; corpus 2,797; catalog revision 6,635; map revision 5,261. The other 3
  pilot files remain unapplied; this is a pilot subset, not H1 completion.
  D20 records the new business pattern vocabulary. A post-apply rename changed
  `marketing-process` to `marketing-plan` to avoid the generic `process` token
  colliding with the retrieval benchmark; the two affected instructions were
  revised to revision 2 and their catalog hashes refreshed (catalog revision
  6,635).

* **H1 blue-ocean-strategy pilot applied:** 11 `InstructionSpec` drafts from the
  blue-ocean-strategy panel decisions (spec manifest SHA-256
  `b6386ef4eba200bd4fdabdae11c841d9a6d018432dca04cd7b1389846f048efa`).
  Every provenance entry carries the content-relative source path
  `skills/blue-ocean-strategy/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. The u3 body explicitly maps five satisfied rows
  to 9–10, four to 7–8, two or three to 5–6 and zero or one to ≤3, and bars
  scores outside those bands. Five strategy-framing units use
  `design-structure`/`research-primary-sources` rather than the overloaded
  `stress-test-a-product-concept`, preserving the live retrieval benchmark. The
  packet carries `panel-evidence.json` with the batch aggregation entry; its
  hash-bound reference is in the committee's per-file `check.panelEvidence`.
  Packet SHA-256
  `fb305fa9781ffee9bccaedb66cc40ab2d2e70cf0773e53fcb31a2f9553582172`;
  committee SHA-256
  `bd2d61bfee0be91fe68542d9473105949f3aac657ac65dc6be0ea6f3f0b885cc`;
  reviewed plan SHA-256
  `f945355694be6edf3c5e551531395911c95114b4e4ae3ba49591127d1c671e3e`;
  applied plan SHA-256
  `7e570a6c401940fe98d8175552e9231c3e3e25afdf37d0063b14ee4aa44f2516`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 13 targets observed as
  `intended`; apply receipt SHA-256
  `657ae90cdb7f77300ef6e989eafdc5c4e42130b08ccdb696923b7f2381bc804c`.
  Applied: 11 instructions, catalog, map; baseline rebuilt to 9 donors / 1,223
  files; corpus 2,782; catalog revision 6,617; map revision 5,246. The other 4
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 good-strategy-bad-strategy pilot applied:** 9 `InstructionSpec` drafts
  from the good-strategy-bad-strategy panel decisions (spec manifest SHA-256
  `73115f0ccca69535de58b785e1cf825ec20f4f6f1fb13e09e9c655d8b85b42fd`).
  Every provenance entry carries the content-relative source path
  `skills/good-strategy-bad-strategy/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. The packet carries `panel-evidence.json` with the
  batch aggregation entry; its hash-bound reference is in the committee's
  per-file `check.panelEvidence`. Packet SHA-256
  `7113f8e68e3bad251506c3fdf38b29f3b44fe43fef0de9709d7d4f68d30473c0`;
  committee SHA-256
  `eb1e7dbbaf9b7f47ae4c1fd88c0d66534141e53083f11f276e5324a492a62bf1`;
  reviewed plan SHA-256
  `890007e3b1f87d568b474199a48984450e3f6cbc00748bf91156d08193fcbfe4`;
  applied plan SHA-256
  `c8aaf895a1ca247e04f39dc40c79e62aa09d700d1c1f47e1997965dff08c7fca`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 11 targets observed as
  `intended`; apply receipt SHA-256
  `5c4bae593f6f03f1b7fd8f27ea23fe220ea6bd8c2f2b9d341bc8dacc9907d98c`.
  Applied: 9 instructions, catalog, map; baseline rebuilt to 9 donors / 1,222
  files; corpus 2,771; catalog revision 6,606; map revision 5,235. The other 5
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 crossing-the-chasm pilot applied:** 13 `InstructionSpec` drafts from the
  crossing-the-chasm panel decisions (spec manifest SHA-256
  `4c033f31923668f7753bb082e05430eb6e1f94304355a046ea51d1e2965fea71`).
  Every provenance entry carries the content-relative source path
  `skills/crossing-the-chasm/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. The packet carries `panel-evidence.json` with the
  B2 aggregation entry; its hash-bound reference is in the committee's per-file
  `check.panelEvidence`. Packet SHA-256
  `b9b3e9bba485e99fa36f5a7fdf32753ce7a92085b68edb5c888da95325bafc89`;
  committee SHA-256
  `f66629b3840ac5946c15de29aac78e36b94d5097f14aad9b8b4a6809efa1064d`;
  reviewed plan SHA-256
  `54d07559149f6280129f8b139661dd4e7fb13996b093791cd9980d1d1a36b96e`;
  applied plan SHA-256
  `2f3db0691f661bdefd79f87d23d04d5695520411b2a1733be3a13f116484a82f`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna re-review returned READY 0 Critical / 0 Important /
  0 Minor after the staged-path query was resolved. Apply returned `applied`
  with all 15 targets observed as `intended`; apply receipt SHA-256
  `9ab2563bc7eb30ca767dc8cc4a354c59c2c9cf4b577bdbf61e8526f33966d682`.
  Applied: 13 instructions, catalog, map; baseline rebuilt to 9 donors / 1,221
  files; corpus 2,762; catalog revision 6,597; map revision 5,226. The other 6
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 obviously-awesome pilot applied:** 12 `InstructionSpec` drafts from the
  obviously-awesome panel decisions (spec manifest SHA-256
  `d557af48f394cbdf99b2d2e06483291d8218392313c40fd677b3f5136509fd75`).
  Every provenance entry carries the content-relative source path
  `skills/obviously-awesome/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. Required-data labels use two-part names
  (`quality-score`, `improvement-list`, `positioning-canvas`,
  `diagnostic-findings`, `corrective-actions`) after review flagged the original
  single-word labels. The packet carries `panel-evidence.json` with the B4
  aggregation entry; its hash-bound reference is in the committee's per-file
  `check.panelEvidence`. Packet SHA-256
  `a6e4b559899501c034fc0f0481e049a7ea07cb261c8dd67cf695f8e1f8d658b1`;
  committee SHA-256
  `4fac3f99443a26094ffa708beeae898109e2f823d5efc662c9babf01987f1fe6`;
  reviewed plan SHA-256
  `87c15a52899085c1b7955ccfd07bdc73486535347b960f34a85f68bd37ed9d17`;
  applied plan SHA-256
  `da2218d7b28a3a7864903c42fe5269f3f1986009ec55baeca4b75319ef78d1f5`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna re-review returned READY 0 Critical / 0 Important /
  0 Minor. Apply returned `applied` with all 14 targets observed as `intended`;
  apply receipt SHA-256
  `976beee4196e2b64cdec6add7c11e037a4712ced0055d449355d8ff12ab5e050`.
  Applied: 12 instructions, catalog, map; baseline rebuilt to 9 donors / 1,220
  files; corpus 2,749; catalog revision 6,584; map revision 5,213. The other 7
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 refactoring-ui pilot applied:** 12 `InstructionSpec` drafts from the
  refactoring-ui panel decisions (spec manifest SHA-256
  `d34e9c890f6b798e98ecb9de3c8969054332396133823f38b6f1aa1abae069f3`).
  Every provenance entry carries the content-relative source path
  `skills/refactoring-ui/SKILL.md`, the source SHA-256 and the full supporting
  per-unit locator. The u4 locator is the explicit `L24-L211`, covering the
  framework intro and all seven principle subsections after review found the
  generated `L24-L27` too narrow. The packet carries `panel-evidence.json` with
  the B4 aggregation entry, including the u4/u12 manual resolutions; its
  hash-bound reference is in the committee's per-file `check.panelEvidence`.
  Packet SHA-256
  `2c99cb0244a9cde7c004b73be3e4050340fed7c0d423cfb3e8a7b1ff3767eb8a`;
  committee SHA-256
  `f3a746f7bbac850f79ae999327626210c623ba3a9672535fb228952dfd782a04`;
  reviewed plan SHA-256
  `a4122435ead9be2f4e13dff71d19fdf0ed039ac81c99be5b97066e836fb039f1`;
  applied plan SHA-256
  `99be53e5080a4ab17b49e7dfe51f61870acec32d6d31c6aa649493fc601027e3`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna re-review returned READY 0 Critical / 0 Important /
  0 Minor. Apply returned `applied` with all 14 targets observed as `intended`;
  apply receipt SHA-256
  `3c29a944da43d5db4618f1d733985640bab9558d0c658fecdf038ef61f71460e`.
  Applied: 12 instructions, catalog, map; baseline rebuilt to 9 donors / 1,219
  files; corpus 2,737; catalog revision 6,572; map revision 5,201. The other 8
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 design-everyday-things pilot applied:** 19 `InstructionSpec` drafts from
  the design-everyday-things panel decisions (spec manifest SHA-256
  `d1b35582aaca9392833611ee72748648727846b5890857e8ff0873d52a3a5a6b`).
  Every provenance entry carries the content-relative source path
  `skills/design-everyday-things/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. The packet carries `panel-evidence.json` with the
  B4 aggregation entry, including the u19 manual resolution; its hash-bound
  reference is in the committee's per-file `check.panelEvidence`, and the
  admission gate binds that committee. Packet SHA-256
  `130a8c05105633732b104e321a68bf96884ac72fa7e55cbb2f22863b5d1ee5e5`;
  committee SHA-256
  `4ae8ad8e17f6ba5a8b97a124ae9a955c314cddc459d3526092e4cb3753684ee2`;
  reviewed plan SHA-256
  `69bbaec7847505954e57b5a56b03b1ffc3c3e145af805d452bdff81cef9ebfbc`;
  applied plan SHA-256
  `67d100c348b00982fca6767087fa76cbaeeebc790f2373f56d71e5c9a245ab79`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 21 targets observed as
  `intended`; apply receipt SHA-256
  `ef5e915e0b03b74cb73a13eac59781915e0e506b1f7ef42ab37de6f9da3fffdc`.
  Applied: 19 instructions, catalog, map; baseline rebuilt to 9 donors / 1,218
  files; corpus 2,725; catalog revision 6,560; map revision 5,189. The other 9
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 ux-heuristics pilot applied:** 23 `InstructionSpec` drafts from the
  ux-heuristics panel decisions (spec manifest SHA-256
  `164b0381ba0ac5d0d874318adc57061939860b385217cb582ade59d920e0f7be`).
  Every provenance entry carries the content-relative source path
  `skills/ux-heuristics/SKILL.md`, the source SHA-256 and the full supporting
  per-unit locator. The packet carries `panel-evidence.json` with the B4
  aggregation entry for ux-heuristics, including the u4/u20/u24 manual
  resolutions; its hash-bound reference is recorded in the committee's
  per-file `check.panelEvidence`, and the admission gate binds that committee.
  Packet SHA-256
  `9c55c04bb603712624e012c05c7ba1004d15f5675ff5eedcf01a6109ababcbcd`;
  committee SHA-256
  `f3af971d8a68b8c08c57f1ebf7fbc3883871291e63d71037a7e36f5b96cec60c`;
  reviewed plan SHA-256
  `4f75058191064ed80c89c09d9d539c2342731aad95a0ddeddbd067b4c6cfa902`;
  applied plan SHA-256
  `bd02868b0dfa7886cf30a7f6a61822dc8fb269c19363f1a23939f92c3e4026f5`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 25 targets observed as
  `intended`; apply receipt SHA-256
  `52c276c8ab417688ce4f34dcf546c28eac3e40c7f834ac3262fe8c66d42d5d60`.
  Applied: 23 instructions, catalog, map; baseline rebuilt to 9 donors / 1,217
  files; corpus 2,706; catalog revision 6,541; map revision 5,170. The other 10
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 lean-ux pilot applied:** 10 `InstructionSpec` drafts from the lean-ux panel
  decisions (spec manifest SHA-256
  `85b2d1141f5d7cdda91146d90a7d88b8b6f02015945906744592207493b86cf4`).
  Every provenance entry carries the content-relative source path
  `skills/lean-ux/SKILL.md`, the source SHA-256 and the full supporting
  per-unit locator. The packet now carries `panel-evidence.json` with the B4
  aggregation entry for lean-ux: every unit's v3/v2/v4 decision, meaning,
  agreement, dissent, source lines and the u10 manual resolution. Its
  hash-bound reference is recorded in the committee's per-file
  `check.panelEvidence`, and the admission gate binds that committee. Packet
  SHA-256 `796d105d56820f85e5e980abc24c4c38476189dfcdca2e7ef8b46426c6d2a82d`;
  committee SHA-256
  `a6a073981ff1350fb173429ce66f22d841760ac834b76b234d418ab977026170`;
  reviewed plan SHA-256
  `3a46464033542b97bc98d34f924dd90fc26fed70c01b658a9a24b6ccdd1662f3`;
  applied plan SHA-256
  `bc38f7f1f37ff56e23a8851c58bb8b5e60ce5fa98907bc662a06c6ebef8c8315`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna re-review returned READY 0 Critical / 0 Important /
  0 Minor. Apply returned `applied` with all 12 targets observed as `intended`;
  apply receipt SHA-256
  `ce089572d40f63120838611845c14a54482638519dbc0fc690a6f23cb9092d92`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,216
  files; corpus 2,683; catalog revision 6,518; map revision 5,147. The other 11
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 lean-startup pilot applied:** 21 `InstructionSpec` drafts from the
  lean-startup panel decisions (spec manifest SHA-256
  `9959560a4fafa766ad883faa48160f054cc092f82297b012301589087035e5a7`).
  Every provenance entry carries the content-relative source path
  `skills/lean-startup/SKILL.md`, the source SHA-256 and the full supporting
  per-unit locator. The decision artifact has a known punctuation-encoding
  defect; the spec body repairs only the encoding and strips source markdown,
  as recorded in `h1-pilot-25/DECISION-ENCODING-REPAIR.md`. Packet SHA-256
  `5d23dd3d0bcf71487b0032d42bc8abb3d65dea3b4d24c727babc36188ffea7c8`;
  committee (normalized selection) SHA-256
  `15f4cac8efbfb20d752aff370733a6af3da6d56a34f9d39bc461a2c9846fc639`;
  reviewed plan SHA-256
  `f63bf9b589fb9175ae63cccf3477e63ce0e947cc4d15951e0ec50ac2d728f5c5`;
  applied plan SHA-256
  `4976595ae77e7a3a4f1897ce11cb049950ca638b2bb9c6cfa208af6cd985dd4b`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 23 targets observed as
  `intended`; apply receipt SHA-256
  `011cb785483a986849bc51dcbb217d6344974236274e20a9e8106fb5b48f7ba7`.
  Applied: 21 instructions, catalog, map; baseline rebuilt to 9 donors / 1,215
  files; corpus 2,673; catalog revision 6,508; map revision 5,137. The other 12
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 mom-test pilot applied:** 10 `InstructionSpec` drafts from the mom-test
  panel decisions (spec manifest SHA-256
  `415c1f79cb6427fbf0ded8e26e997fb07f37080941feacf97ab51bc0e2f04f75`).
  Every provenance entry carries the content-relative source path
  `skills/mom-test/SKILL.md`, the source SHA-256 and the full supporting
  per-unit locator. Packet SHA-256
  `f2361520714f0ff79aa80636d83c04530968dd366a7173879c99137662905a02`;
  committee (normalized selection) SHA-256
  `d4d311524de97317fa07ecfcbba885fa2e6322eaec0d8f689667a6b357faedb7`;
  reviewed plan SHA-256
  `4df2d645910dbe024846bdf4af4feb15f0b3199d585046b21da66e3dc203e5dd`;
  applied plan SHA-256
  `c0c51dfd6c414e81196a65a255e966974ba1eb1bc4d45f6eedbfc925e3575567`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 12 targets observed as
  `intended`; apply receipt SHA-256
  `4db1a1b4639a3ad7168eb8f94e0c9b6e5fc844e605c933edc4f0a545b19297a2`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,214
  files; corpus 2,652; catalog revision 6,487; map revision 5,116. The other 13
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 jobs-to-be-done pilot applied:** 11 `InstructionSpec` drafts from the
  jobs-to-be-done panel decisions (spec manifest SHA-256
  `49f26be117981234f8674419c068d95eae47f49a9cf7da07d8626d3f93bf0cdb`).
  Every provenance entry carries the content-relative source path
  `skills/jobs-to-be-done/SKILL.md`, the source SHA-256 and the full supporting
  per-unit locator. Packet SHA-256
  `2fc3f0cb950949c1f09500c6c582fba9f820b3f3a57d79a156f4e7a3510de78c`;
  committee (normalized selection) SHA-256
  `bde37fbf440b6102ba7df574a5a4280685e69701d2c07af32b57f3017052ae31`;
  reviewed plan SHA-256
  `49c7dfaef59485d3bde5a2d61cc384e024caba66df2fd00843fb64d4bc74bbeb`;
  applied plan SHA-256
  `cd31cca20d2652b9b9e41802af0a22585c4d1b86055147d313a40b991e573bb0`.
  The reviewed plan is the re-review after correcting the full-source rights
  locator from `L231` to `L230`. Rights are a `VPSourceAttribution/v1` with
  `rightsLineage: HOLD`, not legal clearance. T3 Codex/Luna plan review returned
  READY 0 Critical / 0 Important / 0 Minor. Apply returned `applied` with all 13
  targets observed as `intended`; apply receipt SHA-256
  `bee12da88df827c02d54f658ef752ce3da8c5373de7046fb0dbe0508689a3e07`.
  Applied: 11 instructions, catalog, map; baseline rebuilt to 9 donors / 1,213
  files; corpus 2,642; catalog revision 6,477; map revision 5,106. The other 14
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 inspired-product pilot applied:** 10 `InstructionSpec` drafts from the
  inspired-product panel decisions (spec manifest SHA-256
  `9b91a84ea60f2a3d2dff589986cef5e3e565235c557fcc3cc81f31789315caf0`).
  Every provenance entry carries the content-relative source path
  `skills/inspired-product/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. Packet SHA-256
  `4f477c04e3fbdddaff7aec691d07c85ac4620f6e423ae76704173df367be9a33`;
  committee (normalized selection) SHA-256
  `f20378bf6bb9c8b117822de84f4cd9639279c2e2cfc0e66ec995ca29c40fd1a3`;
  reviewed plan SHA-256
  `50dcfabbe4a07a4aeb305450dbfe45adba3eec0af7e83fe4fe12e013c7ecb222`;
  applied plan SHA-256
  `c16682574f4fd8d5373057b10ef87f11796a7ff523fae2a7ea224ea823daf53f`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 12 targets observed as
  `intended`; apply receipt SHA-256
  `b42e08a27be7a55b3553f01acf46396363c3ec79a9b07bcf210a068d0880d2a2`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,212
  files; corpus 2,631; catalog revision 6,466; map revision 5,095. The other 15
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 continuous-discovery pilot applied:** 10 `InstructionSpec` drafts from
  the continuous-discovery panel decisions (spec manifest SHA-256
  `479d80fb713881625694d88000948fe9056453513196affda0716c9cdad4dd81`).
  Every provenance entry carries the content-relative source path
  `skills/continuous-discovery/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. The decision artifact has a punctuation-encoding
  defect in three units; the spec body repairs only the encoding and strips
  source markdown, as recorded in `h1-pilot-25/DECISION-ENCODING-REPAIR.md`.
  Packet SHA-256
  `b35ca9e245653ff7782b0cccddd907c91758f675cb797f4ee1e76fc1cc0cfc02`;
  committee (normalized selection) SHA-256
  `9e86efafda73800c04932495223344385a2225c0dce86f9993e15806826b1504`;
  reviewed plan SHA-256
  `bf0cd4cdfb5f06c9c2a6b76437641067d9b5f013bc8dc0871b14730710409b10`;
  applied plan SHA-256
  `428ac40f24faba6e9bc07bc30f25339380756750da0aa2a334fd0ba9496a1903`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 12 targets observed as
  `intended`; apply receipt SHA-256
  `d37496d102b0c44f884b88a09234a7422f71730f74306bf31e709349dddce0d2`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,211
  files; corpus 2,621; catalog revision 6,456; map revision 5,085. The other 16
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 system-design pilot applied:** 10 `InstructionSpec` drafts from the
  system-design panel decisions (spec manifest SHA-256
  `9ea3af325a6719d9cabc49e2495a7bf0feb84057889816b85aabaa932285b562`).
  Every provenance entry carries the content-relative source path
  `skills/system-design/SKILL.md`, the source SHA-256 and the full supporting
  per-unit locator. Packet SHA-256
  `dbfa3348c125fca17489be1f06a7dfbf4972caab380db413b001db34022590a4`;
  committee (normalized selection) SHA-256
  `96bbacabd74a7e9a9a101ba2f2100e65ab9d1692e4e3661f2c7aaa477740cd21`;
  reviewed plan SHA-256
  `eac90d339c7c35477f1ba5795eb8eea7e9520f9a3e41e042233a003ca9e534b9`;
  applied plan SHA-256
  `5c54c16bf8138c2fa8453ac59d9da29a6a99ad750642e4d773dfab15b39ede1d`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 12 targets observed as
  `intended`; apply receipt SHA-256
  `37106fb4c07d31f3b6f7a80312f48d27b0778351a385a2f4bf2a9a71844602ac`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,210
  files; corpus 2,611; catalog revision 6,446; map revision 5,075. This closes
  the eight-file engineering subset; 17 pilot files remain unapplied.

* **H1 working-with-legacy-code pilot applied:** 10 `InstructionSpec` drafts
  from the working-with-legacy-code panel decisions (spec manifest SHA-256
  `24a5f6ba4b64e482ef937552fdcda3a31e36cc058e5119bca58c8201619eb66e`).
  Every provenance entry carries the content-relative source path
  `skills/working-with-legacy-code/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. Packet SHA-256
  `9e9dff989a9c9b4bbb1f30c41a89303f396c721af045f9c25c904488b8e4782e`;
  committee (normalized selection) SHA-256
  `e2ff391b7de9d5ad72c451862a30d8fed82333fe7ec1390a978502b4a6b66a1d`;
  reviewed plan SHA-256
  `f4710815f03f41bf59d1b702afd70a88cfbd80c6fa85389e4f109db4e72f6f86`;
  applied plan SHA-256
  `bfd56b7d4b53d9dd2bf39d39361b0c23c2c386a80e44c3b220653bbd0dd676a3`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 12 targets observed as
  `intended`; apply receipt SHA-256
  `83349ad65e75f3f5bd5a5f93c99de75f6fe38ab571b31d382fd2cd9573060a1c`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,209
  files; corpus 2,601; catalog revision 6,436; map revision 5,065. The other 18
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 refactoring-patterns pilot applied:** 10 `InstructionSpec` drafts from the
  refactoring-patterns panel decisions (spec manifest SHA-256
  `016e3545b13dcb8bb85d7dec539a012748f4d57919bf92ece4b3b2414577f61a`).
  Every provenance entry carries the content-relative source path
  `skills/refactoring-patterns/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. Packet SHA-256
  `c66185379bac31035dcb1aea5c03a99881bf7a2eae6df8f53e62b3c027edc1db`;
  committee (normalized selection) SHA-256
  `5a96d8d6bec7c5319944806ffad6ba39f14df85301b7eaac8bdfb1cc6fd19d9c`;
  reviewed plan SHA-256
  `ab77bca7a7daa157f4724b9d59bd09cfb746cd5b5a41a1c9edef47c2f7ea8b52`;
  applied plan SHA-256
  `627ee87832587055bd8ea011b5f29955f4a6266c6dbb8fb37f8ead16a266aeac`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 12 targets observed as
  `intended`; apply receipt SHA-256
  `643f6b3e8ee17a2a2bef6ad25a1de810dbf9315e26c1dbea3f25fd42375fb073`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,208
  files; corpus 2,591; catalog revision 6,426; map revision 5,055. The other 19
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 software-design-philosophy pilot applied:** 10 `InstructionSpec` drafts
  from the software-design-philosophy panel decisions (spec manifest SHA-256
  `6d99a49defa5a8bd1d6bf791c89f8244153f2e20019dcd2844ea67bfc5ea906c`).
  Every provenance entry carries the content-relative source path
  `skills/software-design-philosophy/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. Packet SHA-256
  `bf75252a1ed2d8db7b43c39964b8f0b8b2bf32b1a637018fd263121fdb693a0b`;
  committee (normalized selection) SHA-256
  `685d275175aa64d399e6c711afb9aa37d17ec9ccdaff4257f68fc594279782b0`;
  reviewed plan SHA-256
  `f0fc169adcde842bb5d5119149dc1823d0a29b72b42ac3aba7636ab3fa5db9bb`;
  applied plan SHA-256
  `11d718a592631cfb0ef3ff37e978656defad398842949105aeb7ba38299567be`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 12 targets observed as
  `intended`; apply receipt SHA-256
  `b40efb3524675ec3b5616da3a5882ffe78ad81ed562b3094e791e494e93adff5`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,207
  files; corpus 2,581; catalog revision 6,416; map revision 5,045. The other 20
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 domain-driven-design pilot applied:** 10 `InstructionSpec` drafts from the
  domain-driven-design panel decisions (spec manifest SHA-256
  `44353a847f370e1f12e280e67426d82ab68540c57efbe11bade63c7253838969`).
  Every provenance entry carries the content-relative source path
  `skills/domain-driven-design/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. Packet SHA-256
  `979da6714c4e2bdc370d2f71b0ad0de70ab10449afa00ea476804e2ea1ca3cf2`;
  committee (normalized selection) SHA-256
  `ebf5ade3e66315936623c1925ea9bdee41d38ff77f1435e7ec33e830f2c7d257`;
  reviewed plan SHA-256
  `158334be5bea9fb2304799ee81a9d7b312de9f3c233f87a1ccf5fd2cfb07b184`;
  applied plan SHA-256
  `55109fd10fc864e35627ac5471819d092e4bdc8a2729940fc24ac1919b88b806`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 12 targets observed as
  `intended`; apply receipt SHA-256
  `975cd3d238b6b79582ab338d8d95924010178b6ba9b865c5908e44a1c0b791e9`.
  Applied: 10 instructions, catalog, map; baseline rebuilt to 9 donors / 1,206
  files; corpus 2,571; catalog revision 6,406; map revision 5,035. The other 21
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 ddia-systems pilot applied:** 11 `InstructionSpec` drafts from the
  ddia-systems panel decisions (spec manifest SHA-256
  `1e53723ab1529a7d924a8e09820527f5123eb4b7cb77b8a66a38274658ed9eb1`).
  Every provenance entry carries the content-relative source path
  `skills/ddia-systems/SKILL.md`, the source SHA-256 and the full supporting
  per-unit locator. Packet SHA-256
  `4588f07ed46bbe8fb47cff47e6ef21d524e021060514cbef158f5141e5ffabb2`;
  committee (normalized selection) SHA-256
  `fea69273b7ab84c309c03abc45a8383279de4bda697558c26e26759e936572bb`;
  reviewed plan SHA-256
  `bc85e913ff243ca21f4ed0713c3b076d25fc82a448f8c2f99d0a7486c900deb6`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 13 targets observed as
  `intended`; apply receipt SHA-256
  `602e2628698c0ba9420e419db52077bb7b5f0d75405bc29154f1176c15034faf`.
  Applied: 11 instructions, catalog, map; baseline rebuilt to 9 donors / 1,205
  files; corpus 2,561; catalog revision 6,396; map revision 5,025. The other 22
  pilot files remain unapplied; this is a pilot subset, not H1 completion.
  The apply-time plan artifact was overwritten by a tooling defect; the applied
  plan was verified to normalize exactly to the reviewed plan SHA-256. See
  `h1-pilot-25/PLAN-RECONCILIATION.md`.

* **H1 pragmatic-programmer pilot applied:** 11 `InstructionSpec` drafts from
  the pragmatic-programmer panel decisions (spec manifest SHA-256
  `dc604fd8c55fc4e400cb619026e4aef9ab35a9de7e758f8adfd329537d6c1758`).
  Every provenance entry carries the content-relative source path
  `skills/pragmatic-programmer/SKILL.md`, the source SHA-256 and the full
  supporting per-unit locator. Packet SHA-256
  `3210489acdbe77488e70ba2dfc3cc578bbf9fab307803ebeb32a0082388e2308`;
  committee (normalized selection) SHA-256
  `416705e4f20deb183a6277ba18bc003674192da52341f668efa168043fb65db5`;
  reviewed plan SHA-256
  `84eeb202a2b12ee73114ad6633719c2be335c582ebaed147edd21562cdbc8d6b`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. T3 Codex/Luna plan review returned READY 0 Critical / 0 Important
  / 0 Minor. Apply returned `applied` with all 13 targets observed as
  `intended`; apply receipt SHA-256
  `e4a5bdc2a91f22ef7f28a0ca3d8948aa836fbd09b9f2eaee87dc2de2744d7572`.
  Applied: 11 instructions, catalog, map; baseline rebuilt to 9 donors / 1,204
  files; corpus 2,550; catalog revision 6,385; map revision 5,014. The other 23
  pilot files remain unapplied; this is a pilot subset, not H1 completion.

* **H1 clean-code pilot applied:** 10 `InstructionSpec` drafts from the
  clean-code panel decisions (spec manifest SHA-256
  `42b976e9e3c2b405dc7a207b5aaa59636231342bcd6fdbb8f7eaf9ab61d294f4`).
  Every provenance entry carries the source SHA-256 and the full supporting
  per-unit locator. Packet SHA-256
  `d767ced9d925142c158a23603853e82774c1e627a03a9018dc2a61bcacf0d5f9`;
  delegation SHA-256
  `52ef1409c35c43160c1a5b695b009f51c88df3bda58d250aca9e51a34f8cc1af`;
  committee manifest SHA-256
  `2fa8ec4628430883f19fde1849e3b17fda2cc0f1f94f242e43cb040d28e40420`.
  Rights are a `VPSourceAttribution/v1` with `rightsLineage: HOLD`, not legal
  clearance. Apply was `partial-or-unknown`: all 12 targets were observed as
  intended, but the post-write check used a repo-relative provenance path. The
  path was reconciled to content-relative `skills/clean-code/SKILL.md`, catalog
  hashes and the corpus-map key were corrected, and the strict corpus check now
  reports 2,539 instructions with zero issues. Applied: 10 instructions,
  catalog, map; baseline rebuilt to 9 donors / 1,203 files; catalog revision
  6,374; map revision 5,003. The retained converter lock was released only after
  its writer PID was observed not running; the target state was all-intended.
  The other 24 pilot files remain unapplied; this is a pilot subset, not H1
  completion.

* **D18 delegated gate implemented:** `source-packets.ts` now supports
  `VPAlgorithmDelegation/v1`, `VPDelegatedSourceGate/v1` and
  `H1PanelDecisions/v1` committee binding. `evaluateAdmission` accepts an
  explicit delegated authority, requires a human owner, active standing, exact
  committee decisions and `model:` gate actors; the human path is unchanged.
  Tests cover active and revoked delegation; the package suite reports 772
  passed, 4 expected Windows skips and 0 failures. T3 Codex/Luna review is READY
  0 Critical / 0 Important / 0 Minor; no packet is eligible yet.

* **D18 panel complete:** six batches × three blind Codex Luna protocols on all
  25 Wondelai files. The panel covered 391 mechanical units: 219 unanimous,
  164 two-of-three, 8 manual resolutions, 0 unresolved; final decisions were
  230 accept, 80 amend, 0 merge and 81 reject. The decisions artifacts contain
  310 final units with 25 selections and 25 `PASS_MECHANICAL_ONLY` checks;
  every file passed `checkDecomposition` (manifest SHA-256
  `2fa8ec4628430883f19fde1849e3b17fda2cc0f1f94f242e43cb040d28e40420`). The main
  defect is mechanical span width: many units cover only the section heading or
  first line, so the specs must use full-section locators. The panel is
  delegated model review under D18, not admission or human fidelity.

* **D19 algorithm delegation policy:** every declared human-loop decision offers
  the D18 three-protocol algorithm; a user who delegates is asked about a
  scoped, revocable standing preference for that decision type. Legal/rights,
  BR-09 authorization, security/secrets, destructive operations, Runtime/user
  acceptance and other reserved decisions remain human. The offer/preference
  path is policy only; implementation is a separate open task. SR-101, AC-81,
  D19, next-actions and traceability carry the decision. T3 Codex/Luna review
  returned READY 0 Critical / 0 Important / 0 Minor after three Important fixes:
  no default automatic mode, prompt/configuration identity with re-consent, and
  exclusions-first exact matching with ambiguity/ stale-preference escalation to
  the human.

* **D18 blind three-protocol H1 review:** the owner directed that the H1 human
  fidelity/owner-admission loop is replaced by three blind Codex Luna reviewers
  (V3 Delphi, V2 Adversarial, V4 Party chat) plus orchestrator aggregation. The
  decision is recorded in D18; SR-100, Step H H1, AC-47/AC-57/AC-59,
  next-actions and the H1 evidence record carry it. The panel review is
  delegated model review, not human fidelity. The current
  `VPHumanSourceGate/v1` API still requires `human:` actors; a delegated gate
  path must be implemented, tested and reviewed before a packet can become
  eligible. No donor content is admitted by the decision.

* **H1 review-algorithm evaluation:** compared five protocols on a three-file,
  41-unit sample through T3 Codex Luna. The T3 blind judge ranked V3 Delphi
  4.10, V2 Adversarial 3.90, V4 Party chat 3.90, V1 Panel 3.60 and V5 Judge
  panel 2.90. V1 and V5 are unsafe as-is; V4 needs corrections before use. The
  report is at `.tmp/donor-updates/consilium-eval/REPORT.md`.

## 2026-11-02

* **H1 mechanical preparation batch complete:** mechanically decomposed all 25
  approved files into 391 draft units and 4,039 spans, produced 25
  `VPSourceSelection/v1` selections and 25 `PASS_MECHANICAL_ONLY` receipts with
  `semanticReview: PENDING` and `admission: false`, and sealed a preparation
  manifest (`h1-pilot-25/preparation-manifest.json`, SHA-256
  `2caddcd18f9a616b7c65649ced312a4aa276784ebee8b90f726813c8532777dc`).
  Every decisions artifact passed `checkDecomposition`: no duplicate units, no
  unlinked unit, and all non-empty text covered. Units are section headings, not
  accepted norms, and no `VPSourceSpec`/`InstructionSpec`, model fidelity review,
  rights gate or admission exists. A read-only Codex/Luna validation returned
  READY with 0 Critical / 0 Important / 0 Minor; `STATUS.md` records the
  preparation-only boundary and the human review required next.

* **H1 pilot captures sealed:** captured all 25 approved Wondelai files with the
  existing `capturePacket` policy (strict UTF-8, BOM/CRLF/codepoint spans) and
  sealed a manifest under the existing H1 evidence directory
  (`h1-pilot-25/manifest.json`, SHA-256
  `e23514e03b4fb5bd8d4af21751f8b21fc22379ade73c0df5a2ce134e60cbb5bb`).
  The manifest records 25 files, 8/9/8 groups, pinned paths, byte sizes and
  SHA-256 values; the set remains unadmitted. Next: draft units/spans for human
  fidelity review.

* **H1 pilot set approved:** the owner approved the proposed 25-file set
  (8 engineering / 9 product-UX / 8 business-marketing) for preparation on
  2026-11-03. The set remains unadmitted; per-source provenance, full human
  fidelity review and owner admission are still required. Step H H1,
  next-actions and the pilot record carry the approval.

* **H1 25-file pilot proposed:** prepared a balanced candidate set of 25
  Wondelai `SKILL.md` files (8 engineering, 9 product-UX, 8 business-marketing),
  all outside the 14 guided-journey directories, with pinned paths, byte sizes
  and SHA-256 values. The set is proposed preparation only, not admission. A
  read-only Codex/Luna review checked all 25 paths at `c17299649`, the journey
  exclusions, the owner scope, the group balance and the hashes, and returned
  READY with 0 Critical / 0 Important / 0 Minor. Stored under the existing H1
  evidence directory.

* **H1 owner decisions recorded:** the owner allowed Wondelai for general
  methods plus selected product/business methods; set the first pilot at 25
  candidate files; moved the 1,434 CSV rows to H2 after H1; admitted no typed
  reference family now; and defined admission as a recorded repository-owner
  decision with full human fidelity review (a named human reads the full source
  against the instruction and records per-line or per-section decisions). SR-91
  and AC-59 now carry the 25-file pilot; Step H H1, next-actions and the H1
  proposal record the decisions. These decisions set scope, not per-source
  admission; AC-47–AC-59 remain open.

* **Current-state reconciliation:** updated `acceptance.md` live corpus evidence
  to 2,529 instructions, 2,439 classified / 90 unclassified, 1,522 engineering,
  803 multi-domain, 1,202 baseline files and 6,364 catalog revision; the
  2026-11-02 triage report remains labelled as historical. Closed the
  donor-update item in `next-actions.md`: all 8 donors are current and no donor
  batch remains. `check-corpus`, `check-vector`, `check-source-updates`, OKF and
  Markdown checks report clean.

* **Addy and gsd updates validated by Luna:** Codex/Luna reviewed `77595c11`
  and `10366858` read-only and returned CHANGES with one Minor (the
  build-once summary omitted the OIDC-provider condition). Fixed at `d6428765`;
  the re-check returned READY with 0 Critical / 0 Important / 0 Minor. Checks:
  2,529 instructions, 3,008 map records, 1,202 baseline files, catalog revision
  6,364, zero corpus issues.

* **Gsd-core pin advanced:** moved gsd-core from `19f2d5e8` to `bfab8249`
  and updated provenance on 1,343 instructions. Six rules changed: a checker
  `VERIFICATION PASSED` sentinel no longer overrides BLOCKER/WARNING entries in
  prose and an unclassified severity is Critical; a gate caller error reports
  null counts rather than zero; a pause commit uses `docs(pause):`, not `wip:`;
  dotted manifest query ids are normalized to hyphens before validation; a
  GREEN commit counts only when it descends from a RED commit; and a review
  lane over its prompt cap is refused rather than trimmed. Five new review
  instructions cover necessity evidence, trust-boundary guards, idempotent
  pipeline steps, deploy concurrency/timeouts, and build-once promotion.
  Twenty-five new candidates were reviewed and rejected as donor docs, and 212
  packaging/translation documents plus 22 stale map records were reconciled so
  map coverage is complete. Catalog revision 6,364; corpus 2,529; map 3,008;
  baseline 1,202.

* **Addy-skills pin advanced:** moved addy-skills from `aeac41d4` to
  `301b02b1` and updated provenance on 392 instructions. Ten rules changed:
  API errors carry a stable code and message; context compaction follows the
  host limit rather than a fixed 75%; the pre-commit secret scan lists file
  names without printing values; review checks each finding against callers,
  guards and tests and separates regressions from pre-existing defects; every
  enforced gate is proven against a known violation and a clean control; the
  quality script uses the current gitleaks/Semgrep wrappers; crash and
  rollback tests exercise the real boundary; the React quote is corrected;
  inline-paste triggers cover simplify and commit messages; and role queries
  filter by text when the role has no accessible name. Fourteen new eval
  fixtures/graders/prompts were rejected as harness material. Catalog revision
  6,357; corpus 2,524; map 2,791; baseline 1,200.

* **Bmad update validated by Luna:** the independent review at `50bdd652`
  returned CHANGES with one Important finding (the rendered-agent shape source
  was used but not tracked in provenance, map or baseline) and one Minor
  (stale live counts in owner guidance). Both were fixed at `56ebc15e`; the
  re-check returned READY with 0 Critical / 0 Important / 0 Minor. The final
  checks report 2,524 instructions, 2,777 map records, 1,200 baseline files,
  765 pass / 4 skip / 0 fail, typecheck 66 files, OKF 32 concepts, and no
  Markdown failures.

* **Bmad pin advanced:** moved bmad-method from `cfba3ff5` to `bd70c643`,
  updated provenance on 752 instructions, and applied the deletion map:
  `bmad-spec` → `bmad-agent-po/references/spec.md`, `bmad-ticket` →
  `bmad-agent-po` (with the three container templates merged into
  `ticket-template.md`), `bmad-correct-course` →
  `bmad-agent-po/references/replan.md`, and `step-04-present.md` →
  `step-05-present.md`. The source baseline was rebuilt with 1,200 files; the
  corpus map has 2,777 records; the catalog revision is 6,356; NOTICE carries
  the new pin. `check-corpus` reports 2,524 instructions and zero issues;
  `check-source-updates` reports 0 affected files.

* **Bmad B10 staged:** added 10 new `bmad-agent-po` instructions for the
  owner's dispatch, ticket reading and status answers, the `tickets/` tree
  layout, entry refine flags, leaf pulling, source-conflict refinement,
  load-bearing companions, epic refinement, and parent initiatives. The
  remaining new candidates were merged into existing ticket, review, shape
  and override instructions or rejected with a reason. Catalog revision 6,354;
  `check-corpus` reports 2,524 instructions and zero issues.

* **Bmad B9 staged:** updated 16 `bmad-agent-*`, `bmad-toolsmith`,
  `bmad-deep-recon`, `bmad-product-brief` and method-help instructions. Agents
  now read the ticket first and work from its Requirements; the PM hands a PRD
  to Sofia; deep research takes its requirements frame from the ticket; product
  brief reads a ticket in full; customization points to `bmad-toolsmith`; and
  the toolsmith shape rules recognize a rendered agent and its renderer-owned
  overrides. Catalog revision 6,344; `check-corpus` reports 2,514 instructions
  and zero issues.

* **Bmad B8 staged:** updated 12 `bmad-walkthrough`, `bmad-prfaq` and
  `bmad-forge-idea` instructions. A walkthrough reads the target's ticket first
  and trusts it, opens on the ticket's intent, lists the move repertoire on
  block 1, prefers moves not yet suggested, answers a question in-session, and
  gains `Demo` and `Draw` moves that save their artifact in the walkthrough
  folder. The PRFAQ reads a ticket in full itself and keeps it out of the
  artifact scanner, and its distillate hands off to Sofia (`bmad-agent-po`).
  The forge offers a hardened idea to Sofia as the input for the initiative's
  requirements. The bmad pin is **not** advanced; catalog revision 6328;
  `check-corpus` reports 2,514 instructions and zero issues.

* **Bmad B7 staged:** updated 12 `bmad-retrospective`, `bmad-correct-course`
  and `bmad-project-context` instructions. The retro reads the epic file in
  full against its Requirements and Done when, opens the initiative only for a
  `covers` id the epic does not restate, reads story files in full, inventories
  run folders and companions, and treats reconciliation as a change to the
  ticket through `bmad-agent-po`. Replanning now names the change and its
  evidence, classifies it as a required or delivery change, routes to `spec.md`,
  re-slicing, or a drop, compares adjust/rollback/cut-scope, and records the
  reason without a separate proposal file. The 9 correct-course sources wait
  for repointing to `bmad-agent-po/references/replan.md`. The bmad pin is
  **not** advanced; catalog revision 6316; `check-corpus` reports 2,514
  instructions and zero issues.

* **Bmad B6 staged:** updated 8 `bmad-build` and `bmad-build-auto`
  instructions. The build reads a ticket file in full as intent, never re-reads
  its `sources:`, and opens a companion only where the ticket points. The
  plan's `context:` carries the companions the work needs, the frozen block
  holds the ticket's Description and Requirements as read, and readiness now
  requires a `## Verification` section that runs every test file a loaded
  companion lists. Implementation runs those commands before judging the diff,
  and a failing command is unfinished work. A pre-verified gap finding is
  accepted as filed: code-review triage fixes it at `Important`, while build
  review renders its verdict from the filed evidence. The bmad pin is **not**
  advanced; catalog revision 6304; `check-corpus` reports 2,514 instructions
  and zero issues.

* **Bmad B5 staged:** reviewed the 56 `bmad-ticket` instructions against the new
  `bmad-agent-po` owner. Updated 6: slicing now cuts epics by capability and
  deployment boundary rather than owner, a parent initiative may own child
  initiatives instead of epics, approval means a repo commit while tracker
  publication stays separate, `tickets.py move` retires the old entry id, a
  requirement may be owned by a child initiative on a parent, and a source
  conflict offers its correction through `spec.md`. The remaining 50 rules
  still hold; their 56 bmad-ticket source entries wait for the final repoint to
  `bmad-agent-po`. The bmad pin is **not** advanced; catalog revision 6296;
  `check-corpus` reports 2,514 instructions and zero issues.

* **Bmad B4 staged:** updated 24 `bmad-code-review` and `bmad-review`
  instructions. Review content now includes a ticket; the review target carries
  the story or epic file; the launch prompt passes the ticket path and takes
  intent from its Requirements; the verification-gap lens has four shapes,
  including a stale test; screening is per part, test-only parts are kept,
  build/CI-checked changes are skipped, and static text and LLM output are not
  worth a test. Triage now normalizes raw findings as `R` ids in a triage file,
  grades them with the Critical/Important/Minor rubric, groups them into `F`
  findings without deduplicating first, routes separately, and renders the
  report from the triage file. The bmad pin is **not** advanced; catalog
  revision 6290; `check-corpus` reports 2,514 instructions and zero issues.

* **Bmad B3 staged:** reviewed the 17 `bmad-spec` instructions against the new
  owner. `give-every-capability-an-intent-and-a-testable-success` now covers
  requirements as well as capabilities, and `keep-the-capability-ids-stable`
  applies to ticket `R<n>` ids. The removed `bmad-spec` sources are mapped to
  `bmad-agent-po/references/spec.md`; the 17 repoints wait for the final pin
  batch. The bmad pin is **not** advanced; catalog revision 6266;
  `check-corpus` reports 2,514 instructions and zero issues.

* **Bmad B2 staged:** updated 10 architecture and UX instructions for ticket-first
  work: read the epic ticket in full, trust its Requirements, open sources and
  companions only where the ticket points, bind architecture decisions to ticket
  `R` ids, make the reviewer gate cover every ticket requirement, mirror ticket
  names in journeys, close IA against ticket needs, and read the ticket even in
  headless runs. The bmad pin is **not** advanced; this is a staged content
  batch, not an admission or fidelity claim. Catalog revision 6264;
  `check-corpus` reports 2,514 instructions and zero issues.

* **Bmad B1 staged:** updated 6 instructions for ticket-aware PRD and QA work:
  read the initiative/epic first, treat its Requirements as settled, read the
  ticket file in full, scan the epic folder for resume, hand off to Sofia
  (`bmad-agent-po`), let the PRD feed ticket Requirements, and make QA read the
  epic/story before listing scenarios. The bmad pin is **not** advanced and
  provenance remains at `cfba3ff5`; this is a staged content batch, not an
  admission or fidelity claim. Catalog revision 6254; `check-corpus` reports
  2,514 instructions and zero issues.

* **Multi-direction vector and change authority:** `VECTOR.md` now separates the
  global synthesis from direction vectors (engineering, product/design,
  operations, documentation, communication), adds the
  `AUTO`/`DERIVED`/`REVIEW`/`OWNER`/`BLOCKED` authority matrix, and points
  opposing instructions and defaults to D12 and the methodology profile.
  `Direction` is appended after `Result` in the batch table; no `REPAIR.md` or
  second status ledger is created. Luna's remaining ambiguity in the
  product/design row was fixed: a product default applies only to
  `user_decision: false` groups. `check-vector` remains 2 batches / 2,514
  instructions / 2,776 map records / 1,202 baseline files.

* **Instruction change vector:** added `docs/VECTOR.md`, combining the
  superpowers and matt-skills batch directions into one living document with a
  batch table and update rule. Added `scripts/vector.ts`,
  `scripts/check-vector.ts` and `tests/vector.test.ts`; the check fails when a
  processed donor pin or the latest corpus, map or baseline count is stale. The
  batch workflow now updates `VECTOR.md` before commit. Package suite: 765 pass /
  4 skip / 0 fail / 3,806 assertions; typecheck 66 files; OKF 32 concepts / 0
  failures; Markdown 7 docs / 79 links / 0 failures.

* **Matt-skills donor batch:** advanced `matt-skills` from `49dd158d` to
  `4ae2317d` and processed the second donor update. All 69 existing matt-skills
  instructions carry the new provenance revision; 8 instructions gained the
  fresh-context subagent rule or the chief-of-staff wiki/procedure rules; 2 new
  instructions were added (`keep-durable-memory-in-a-shared-wiki` and
  `add-automation-triggers-gradually`). The 5 remaining `software-factory`
  reference files were rejected as in-progress reference, 4 changeset or
  contribution files were rejected, and 16 deleted changesets were removed from
  the map. The corpus is 2,514 instructions, the map 2,776 records and the
  baseline 1,202 files; all 8 donor sources are `current`, and `NOTICE` cites the
  new matt-skills pin. Catalog revision 6248, map revision 4982. Changelog rule:
  D6 and `write-the-change-log-newest-first-under-date-headings`; this entry is
  newest-first. Checks: `check-corpus` 0 issues; package suite 764 pass / 4 skip /
  0 fail / 3,804 assertions; typecheck 63 files; OKF 31 concepts / 0 failures.

* **Superpowers donor batch:** advanced `superpowers` from `bb92a777` to
  `2ce8aa15` (v7.0.1) and processed the first donor update. All 87 existing
  superpowers instructions now carry the new provenance revision; 4 source paths
  moved to the new reference files (`batching`, `handling-reports`, `fix-loop`,
  `preflight`); 6 instructions gained reference provenance; 9 instructions
  followed renamed reference files; 2 new instructions were added
  (`lay-out-approaches-before-design`,
  `require-human-authored-issue-summary`); 18 deleted files were removed from the
  map and 2 unused reference files were rejected. The corpus is 2,512
  instructions, the map 2,782 records and the baseline 1,201 files; all 8 donor
  sources are `current`, and the package `NOTICE` cites the new superpowers pin.
  Content was updated for the new first-message/approach
  and design-gate rules, playback wording, ledger resume rules and the required
  human-authored issue summary. Catalog revision 6177, map revision 4981.
  Changelog rule: D6 and corpus instruction
  `write-the-change-log-newest-first-under-date-headings`; this entry is
  newest-first. Checks: `check-corpus` 0 issues; package suite 764 pass / 4 skip /
  0 fail / 3,804 assertions; typecheck 63 files; OKF 31 concepts / 0 failures.

* **Donor update triage:** checked the 8 corpus donors against upstream on
  2026-11-02. Seven have newer revisions; Open Knowledge Format is current.
  Read-only triage against `source-baseline.json`: 1,526 added, 974 modified,
  83 deleted; 291 modified and 16 deleted used files affect 1,234 instructions;
  61 new Markdown candidates (superpowers 10, BMAD 18, matt 6, GSD 27) and 1,465
  rejected new files (non-Markdown, changesets, tests/evals, harness). No corpus
  instruction was changed; conversion remains a reviewed batch. Added
  `donor-updates.ts`, `triage-donor-updates.ts`, the SR-99 triage clause and
  AC-80. Changelog rule: D6 and corpus instruction
  `write-the-change-log-newest-first-under-date-headings`; this entry is
  newest-first under the 2026-11-02 heading. Package suite 764 pass / 4 skip /
  0 fail / 3,804 assertions; focused tests 4 pass / 10 assertions; typecheck 63
  files; OKF 31 concepts / 0 failures; Markdown 7 docs / 53 links / 0 failures.

* **Project-document bootstrap implemented:** added the self-contained
  `vida-bootstrap` source entry, nine role texts, registry/schema and composer;
  sixteen roles map to seven families, with base-only use limited to inspection.
  Adapted vp-mode/vp-setup and README for explicit project paths and the host-shim
  profile. Root adopted the source map/profile without runtime/template or host
  installer edits. Focused checks: 18 pass; package: 746 pass, 4 skip, 0 fail;
  typecheck: 56 files; OKF: 30 concepts. Foreign-cwd bootstrap/retrieval and
  missing/invalid explicit-profile refusal passed; the 8-ID map passed its
  receipt. Independent Luna source review ACCEPT: 0 Critical / 0 Important /
  1 Minor; Root corrected the stale implementation/adoption checkbox state.
  The fresh child context consumed the actual bootstrap/profile/bundle and
  checked the receipt. AC-74–AC-78 now carry bounded component/project/contract
  evidence. Pinned Knip exits 1 on an unchanged Agent config hint, with
  `issues: []`; no gate was weakened.

* **Bootstrap init audit:** the JSON result now exposes `complete`, `defaulted`
  and `requiresRoleOrFamily`, so a launcher can distinguish a complete
  orchestrator bootstrap, a complete agent base+family bootstrap, and an
  agent base-only inspection. Text mode remains unchanged. Tests cover the
  no-selector default, explicit orchestrator, agent base-only and agent
  base+delta states, including CLI `--json` parity (bootstrap 5 pass / 118
  assertions; full package suite 747 pass / 4 skip / 0 fail). `--require-complete`
  rejects an incomplete agent bootstrap with empty stdout and
  `BOOTSTRAP_ASSIGNMENT_INCOMPLETE`. The documented init rule allows the advisory
  default only for direct orchestrator requests and requires a complete agent
  result before a delegated agent proceeds.
  Luna design review returned CHANGES Minor: the final contract reuses `role`
  and `tags` instead of adding redundant mode/base/delta fields.

* **Delegation wait/join contract:** the orchestrator role now owns the
  delegation decision and join, and may pause only through a host-provided
  wait/completion mechanism; silent pause, polling, sleep and busy-wait are
  forbidden. The agent role leaves wait/join with its orchestrator and returns
  `status: blocked` with reason `needs_input` instead of waiting, unless the
  envelope explicitly permits sub-delegation. The bootstrap entry cross-references
  the rule, and the role-text test pins it (bootstrap file 6 pass / 123 assertions).

* **Host delivery: third skill:** `vida-bootstrap` is now in the installer
  inventory, explicit Claude/Cursor manifest skill lists, Muse capabilities and
  the manifest schema. Directory-based Codex/Pi selectors already include the
  complete `skills/` tree. Tests cover all three skills in installer, payload and
  manifest generation (installer/payload 7 pass; build-manifests 64 pass / 1 skip).
  Host qualification, production manifest inputs/outputs and native installation
  acceptance remain open.

* **Knip gate remains open:** the pinned `lint:knip:pinned` gate exits 1 with
  `{"issues":[]}` and a config hint for the Agent `knip.config.ts` self-entry.
  Removing that entry fixes the pinned gate but makes the pre-commit hook report
  the config file as unused; the entry is restored. This is an unresolved Agent
  config conflict, not a Powers PASS.

* **F/G/H closure assessment:** F remains open because AC-22 needs a real finding
  event and semantic/equivalence evidence; AC-20/21/23/24 remain component-only.
  The G handoff packet is ready but unsent and unaccepted; this lane has no
  send/admission channel. H1 remains blocked by missing rights-cleared source
  admission and human fidelity evidence. No closure or acceptance is claimed.

* **G ownership correction:** the D3/D8 Agent-runtime request and its handoff are
  owned by the Agent runtime developer, not Powers. G was removed from the active
  Powers queue and closure conditions; `REQ-D3-D8`, `VP-7` and the Step G plan
  remain as historical handoff evidence only.

* **F data-plane separation:** F is now explicitly Powers Standalone only. VP-5
  and VP-6 are the active planning records; VP-7, D3+D8, Agent `WorkItem/v1`,
  runtime findings/artifacts and Runtime acceptance are Agent-owned read-only
  references outside F closure. AC-20–AC-24 are scoped to Powers Standalone.

* **Product instruction ownership:** product-specific source map, role bootstrap,
  explicit-profile procedure and project-local commands moved from the root
  `AGENT.sidecar.md` into `packages/powers/AGENTS.md`. The root sidecar now owns
  only project roots, shared policy and pointers. Agent runtime integration
  remains outside Powers; the current Powers task list is recorded in
  `docs/next-actions.md`.

* **F closure decision:** on 2026-11-02 the owner closed the F workstream for
  Powers Standalone component evidence. AC-22 remains partial/deferred; no real
  finding event, semantic equivalence, real store, host or Runtime acceptance is
  claimed. The F task ledger and acceptance document record this bounded closure.

* **H1 gap routing:** H1 now applies the existing `request-clarification.md`
  policy. Missing or technically invalid evidence is an automatic block/reject;
  ambiguity or conflict asks the decision owner; rights, fidelity and admission
  remain manual. Only dependent work blocks; independent H1 preparation may
  continue.

* **Instruction-first clarification:** orchestrator and agent bootstrap texts now
  consult sidecar, instructions, approved decisions and declared conflicts before
  asking; retrieve or block deterministic gaps; ask only for unresolved material
  ambiguity/conflict, permission or a human-owned/manual decision. Agents route
  questions to the orchestrator and do not infer rights, fidelity or admission.
  Luna review returned CHANGES; the final text includes human-owned decisions,
  declared-conflict handling and agent routing. Role-text test: bootstrap 6 pass /
  130 assertions; bootstrap + skill-contract 19 pass / 214 assertions.

* **Step F reconciliation:** focused `findings`, `artifacts` and `catalog-cli`
  tests pass 141 / 0 fail / 1,255 assertions; the then-current package suite was
  746 pass / 4 skip / 0 fail. No real findings or artifacts store exists.
  AC-20/21/23 remain component evidence, AC-22 partial and AC-24 component-only;
  the 12 `REQ-D3-D8` source-binding inputs require rebind before handoff. Step F
  remains open; no host or Runtime acceptance is claimed.

* **G rebind:** `REQ-D3-D8` now binds the current local Source
  `ac5a70da96cee838023af139b83227227dbb9334` and rehashed 12 current inputs;
  `origin/main` remains `68d948f329167c67d80e8457d7f8f90cda7311f1`, so the
  binding is explicitly local and unpublished. The historical `fafb401` binding
  is retained. The request remains unsent and unaccepted; no handoff, admission
  or Runtime acceptance is claimed.

* **Project-document bootstrap authorized; B/S before code:** the repository
  owner selected direct project-document adoption and required Powers-owned
  orchestrator/agent bootstrap. D4, BR-25, SR-98, AC-74–AC-78, the local entry,
  traceability and active queue now record this contract. The sidecar/profile
  remain project-owned; native harness installation and Agent integration stay
  separate. This entry records the requirement update only: implementation,
  fresh tests and project usage are not yet claimed. Prior dirty source and
  historical receipts are preserved.

* **D17 source-attribution boundary:** the owner directed on 2026-11-02 that
  Powers does not perform a legal-risk assessment. D17 replaces the former
  rights-cleared gate with exact source attribution/link plus owner admission:
  canonical path/URL, pinned revision (or retrieval date and digest), author/title,
  license label and license path as metadata, exact locator and required notice
  text. A missing, stale or contradictory record blocks the dependent unit;
  ambiguity asks the owner; a complete record needs no question. BR-22,
  SR-81/SR-89, AC-47/AC-57/AC-74, Step H H1–H3, next-actions, traceability,
  README/index and the bootstrap clarification text now use attribution language.
  Historical rights dossiers remain evidence, not a current gate. Independent
  Luna review returned CHANGES on four wording gaps (attribution described as
  undecided or manual, a NOTICE legal-clearance line, and a missing H3 fidelity
  receipt); all four were corrected. Package suite 747 pass / 4 skip / 0 fail /
  3,757 assertions; bootstrap 6 pass / 132 assertions; bootstrap + skill-contract
  19 pass / 216 assertions; typecheck 56 files; OKF 31 concepts / 0 failures;
  Markdown 19 docs / 106 links / 0 failures.

* **D17 minimal record:** reduced per-source attribution to the existing
  `provenance` entry (`donor`, `license`, `revision`, `path`) plus only `sha256`
  and `locator`. One instruction may have several entries; a merged instruction
  is current only when every entry is current. Staleness is derived per source as
  `current`, `pin-stale`, `stale`, `missing` or `unknown`. Author/title, license
  text/path and notice stay with the source file, donor manifest and `NOTICE`; no
  new catalog or duplicate fields. Follow-up Luna review closed two evidence
  gaps: author/title is required metadata (an incomplete record blocks), and the
  role-text test now pins attribution-recorded plus manual fidelity/admission.
  Checks: bootstrap 6 pass / 135 assertions; bootstrap + skill-contract 19 pass /
  219 assertions; OKF 31 concepts / 0 failures; Markdown 3 docs / 29 links /
  0 failures.

* **Donor update baseline:** added `VPSourceBaseline/v1` and
  `source-baseline.json` for the 8 corpus donors: 1,193 files that produced 2,510
  instructions, each bound to the `donors.yaml` revision with SHA-256 and byte
  length. `build-source-baseline.ts` is the only writer and refuses a clone HEAD
  mismatch; `check-source-updates.ts` is read-only and reports `current`,
  `pin-stale`, `stale`, `missing` or `unknown` with affected instruction IDs. A
  donor revision change alone is not stale; only a changed file hash is. Live
  check: 8 donors / 1,193 files / 2,510 covered / 0 affected. Package suite:
  760 pass / 4 skip / 0 fail / 3,794 assertions; focused source-update tests:
  13 pass / 33 assertions; typecheck 60 files; OKF 31 concepts / 0 failures;
  Markdown 9 docs / 55 links / 0 failures.

## 2026-10-31

* **Skill entries carved, path contract fixed:** `vp-mode` now keeps the every-run rules in `SKILL.md` and loads `references/profile.md`, `examples.md`, `bundle.md`, `findings.md` or `artifacts.md` only at the branch that needs it. Every script command uses `<skill-dir>`, the directory the host reports for the loaded skill, so an installed plugin no longer depends on the consumer cwd; the receipt path is explicit. `vp-setup` keeps five steps (detect, inventory, resolve, write/`--dry-run`, verify) without the duplicated sentence. `skill-contract.test.ts` now checks frontmatter, reference reachability, absence of cwd-relative commands, the every-run rules and the receipt report shape the validator accepts. A behavioral probe answered the bundle-limit question with no catalog call and ran one search plus one multi-ID get for the telemetry task; its receipt attempt failed on a missing report shape, which is now specified in the entry and pinned by a test. The earlier local-model attempt was partial and its log claim was removed. Package gate: 740 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Agent Skills frontmatter added to both shipped skills:** The installer/payload test exposed a real discovery defect: `vp-mode/SKILL.md` and `vp-setup/SKILL.md` started with a heading and carried no YAML frontmatter, so Codex, OpenCode and Pi could not route them as Agent Skills. Both files now declare `name` and `description`, matching their directory names and staying inside the length limit. A new `plugin-payload.test.ts` pins identity/version parity across `package.json`, `plugin.json`, the Codex manifest and the marketplace entry, plus the Pi package metadata and both skill headers. The Codex sandbox was reinstalled and its cached copy shows the frontmatter; OpenCode junctions and the Pi local package read the same source. Package gate: 737 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Portable plugin payload and per-host installation:** The package now ships the generic payload the research selected: root `plugin.json` (Agent Plugins 1.0.0), the existing `skills/` tree, a Codex compatibility manifest, a repo marketplace entry, and Pi package metadata (`pi.skills`, keyword `pi-package`). `config/plugin-manifest-inputs.json` selects `portable` and `codex`; `build-manifests --check` is green. A new `scripts/install-plugin.ts` links both skills into OpenCode's `.opencode/skills` (project) or the shared `.agents/skills` (Pi/user) with junction/symlink, refuses a conflicting target, and verifies an existing installation without writing. Isolated tests: Codex accepted the package as a local marketplace in a sandbox `CODEX_HOME`, Pi installed the local package in a sandbox home, OpenCode received both junctions and `--check` passed. OpenCode host startup itself was not run; installation is structural plus documented discovery. Package gate: 735 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **`--top N` for one compound intent:** `search --for … --top 2` now returns the union of two capabilities instead of forcing the caller to split one intent into two searches. A rank is accepted only when it contributes a matched token the higher ranks did not already cover, so `architecture testing` yields `design-structure,write-tests-first` while `characterization test before refactor` is refused because both candidates match only `test`. The branch keeps the weak-match warning, rejects `--top` without `--for`, outside 1–3, or combined with explicit tags, and reports the requested count. The benchmark's stage set grew by eight recorded phrases to 28 cases. Package gate: 730 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Pattern phrase aliases can outrank a weak capability match:** A phrase alias that targets a pattern could never win while any capability matched one name token, so `one owner per document` still landed on `write-knowledge-documents` instead of `single-source-of-truth`. The resolver now lets a pattern phrase alias win when its score is strictly higher than the best capability's; capability-first behaviour is unchanged everywhere else. The 20 recorded stage phrases now resolve 20/20 on the first pass, and the benchmark keeps all 20 as regression cases. Package gate: 729 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Phrase aliases and a documented vocabulary-formation rule:** The eight stage trials showed the first-pass resolver failing on overloaded nouns: `scope` landed on tool reach, `dependency` on the supply chain, `migration` on stored data, `design` on the UI. Adding more capabilities would have increased that surface, so the dictionary now carries phrase aliases that connect a natural multi-word intent to an existing tag: `consumer migration`, `data migration`, `hard constraints`, `test suite`, `acceptance evidence`, `risk classification`, `system specification`, `decision record`, `permitted actions`, `task packet`, `single writer`, `step count`, `smallest coherent change`, `focused checks`, `single owner`, `one owner`, `data loss`, `caller migration`, `pull request review`, `code review`. A phrase alias scores above one generic word and never above a multi-token name match; `check-corpus` now keys collisions on the full normalized phrase so two aliases cannot silently map one phrase to two tags. `README` and SR-03 record the formation rule: a new capability only for a distinct norm, an alias for a natural phrase that already names one, with a recorded intent and a collision check. A 20-phrase stage probe now resolves 19 on the first pass; the one remaining miss (`one owner per document`) prefers a capability over the `single-source-of-truth` pattern. Package gate: 728 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Nearest tags on an unresolved or weak intent, one step shorter:** When `--for` finds no capability or pattern, the CLI now lists up to three nearest dictionary entries from the same terms instead of only telling the caller to run `tags --query`; a `weak` line lists its nearest alternative tags with scores. The hint text lives in `suggestionHint`, so both paths share one tested formatter. A two-cell trial showed the list is heuristic, not authoritative: one cell went straight to a listed tag, another followed a plausible `harden-validation` suggestion, discarded it, and then used `tags --query`, so the skill now says to treat the list as heuristic and to search it only when the name plausibly matches. The measured cell that also ran its receipt used 14 shell commands, one `get` and one tag query against 21 commands before. Package gate: 720 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Receipt accepts the tag the fallback actually chose:** The quality trial surfaced a disagreement between two parts of the contract. Step 2 of the skill may replace the terms with a canonical tag after `no capability matched`, and the receipt then re-resolved the old terms and rejected the map. An intent may now declare `capability` or `pattern` next to its terms; the receipt validates the declared tag, rejects a tag that carries no instruction, and still rejects an intent with neither a resolution nor a declaration. `check-retrieval.ts` reads the map from stdin (`--report -`), which is how one trial cell finally self-checked with exit 0. Package gate: 719 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Quality hillclimb on recorded intents, and a receipt that needs no file:** The next metric after the resolver split was the share of recorded intents that resolve to the expected tag. The bench grew from 24 to 35 recorded phrases taken from today's sessions, which exposed two real misses: "request intake triage requirement clarification" resolved to `triage-reports` rather than the mixed-intent expectation, and "explore alternatives tradeoffs before deciding" won `decide-on-deprecation` on the generic verb "deciding". `decide` is now a generic action token, so the second phrase resolves as `weak` and sends the agent to `tags --query` instead of a confident wrong answer. Measured floor: 18/20 on the expanded probe before the change, 20/20 after; the package benchmark now holds 30 resolved, 3 weak and 2 unresolved cases. `check-retrieval.ts` also accepts `--report -`, so a read-only session can pipe its intent map to the receipt instead of writing a file, which was the reason both earlier verifiers skipped the check. Package gate: 718 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Ukrainian removed from the remaining fixtures, and the encoding trap recorded:** A UTF-8-aware scan of `packages/powers` found exactly one non-English artefact: a Ukrainian place name used three times as a Unicode body fixture in `tests/prepared-convert.test.ts`. It is now `Grüße`, so the fixture still covers two-byte UTF-8 and the astral-plane emoji while no Cyrillic remains in the package. The change was delegated to a writer and checked by independent verifiers; both verifiers confirmed the three-line diff, the unchanged assertions and a passing focused suite, and both abstained from the character counts because their shell quoting failed, which is the correct outcome for an unrun check. Direct verification with Bun then reported zero Cyrillic characters, zero replacement characters and 52 passing tests in the file. The earlier claim of 1,257 Cyrillic files came from reading UTF-8 with the Windows PowerShell default encoding; that trap is now recorded in `AGENTS.md`, and encoding checks use Bun or Node with absolute paths. Package gate: 717 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

## 2026-10-30

* **Retrieval architecture: one resolver module, a confidence signal and two measurement tools:** Terra's two research runs (`design-from-caller-usage`, `define-the-contract-before-the-code`, `design-deep-modules`, `abstain-when-the-check-is-not-inferable`, `keep-the-quality-bar-as-a-rising-floor`) and the owner's own bundle (`converge-on-target-architecture`, `preserve-behaviour-exactly-when-you-simplify`) converged on the same gap: the task-to-tag resolver had no interface of its own and answered confidently when it only matched a generic verb. The resolver now lives in `skills/vp-mode/scripts/retrieval.ts` as one module that returns a status, up to three ranked candidates with score and matched tokens, and one capability with its most frequent pattern; `catalog-cli.ts` keeps flag parsing and printing only. A resolution that rests on one generic action word with no declared alias is printed as `weak match` and treated as unresolved by the skill. A declared alias now contributes one point and still sets the earliest-token position, so a specific noun beats a generic verb but cannot outrank a multi-token match: "migrate external consumers off deprecated endpoint" resolves to `migrate-consumers-off-the-old-system` instead of the deprecation decision. The dictionary gained `architecture`, `architectural` and `modules` for `design-structure`, which removes the `architecture improve -> improve-performance` miss. `retrieval-benchmark.test.ts` pins 20 recorded intents, 2 generic-verb phrases that must stay weak and 2 phrases that must stay unresolved, and reports alias coverage. `scripts/check-retrieval.ts` validates an intent-to-ID map and exits 0/1/2 for valid, findings and unreadable input, so a session report is checked by a receipt instead of by the model's own claim. Package gate: 717 passed, 4 Windows skips, 0 failures, 100 % functions and lines, typecheck 51 files, corpus 2,510 instructions / 0 issues.
* **Five-cell skill trial, and the ID-guessing failure it exposed:** The same six-intent case ran concurrently as `opencode`/DeepSeek 4.1 Flash, `codex`/Luna, `pi`/Luna, `pi`/DeepSeek 4.1 Flash and `pi`/Nemotron Bolt, with each agent reading `SKILL.md` instead of receiving the procedure in the prompt. Three cells retrieved a full bundle: `opencode`/DeepSeek (10 IDs, six intents, `get` exit 0, 8,256 content bytes, nine shell calls, 205 s), `pi`/DeepSeek (10 IDs, six intents, 8,933 bytes, seven shell calls, 39 s) and `pi`/Luna (10 IDs, five intents plus a partial migration pick, 7,384 bytes, seven shell calls). All reported IDs exist in the catalog and no ID is reused across intents. The `codex`/Luna cell failed retrieval: it selected plausible IDs for five intents, then sent the invented `call-a-fix-only-when-all-five-conditions-hold`, which does not exist, and stopped with `get` exit 1 instead of paging the 103-row verification search. `pi`/Nemotron Bolt never started ("the provider could not start this turn"), so it contributes no evidence. Step 4 now states that an ID is never reconstructed from a title and that an absent expected ID requires another page or search. The two observation gaps the cells reported are real content gaps: no instruction covers an error-budget/SLO target for the 2 % rate, and no instruction covers API versioning or a sunset notice.
* **Retrieval procedure rewritten as six steps:** The `vp-mode` skill now carries one procedure instead of a dense paragraph: one focused `--for` per intent with 3-6 terms, a fallback on the printed `no capability or pattern matched`, paging with `--offset` that continues the same search, the rule that search rows are IDs and tags are filters, one multi-ID `get` through `catalog.compose`, and a final check that every intent has a unique ID and that applicability and obligation fields are present. The reason is behavioural, not editorial: blind sessions ignored the prose and still sent tags to `get`, searched whole task sentences, or stopped at page one. The bundle-limit, profile, compose-boundary and authorization clauses are unchanged. Package gate: 698 passed, 4 Windows skips, 0 failures, 100 % functions and lines, typecheck 46 files, corpus 2,510 instructions / 0 issues.

* **Diagnosis and observability aliases, and a pattern fallback for `--for`:** Session logs showed `--for "intermittent HTTP 500 deploy diagnosis"` and `--for "alerting observability error rate monitoring"` both ending in `no capability matched`, because "diagnosis" does not stem to `debug` and observability terms live in pattern tags, not capability names. The dictionary now aliases `diagnosis`, `incident`, `troubleshooting`, `rca` to `debug-root-cause`; `observability`, `alerting`, `monitoring`, `telemetry` to `instrument-production-code`; and `docs`, `readme`, `guide` to `write-technical-prose`. `--for` additionally falls back to the most frequent matching pattern when no capability scores, ordered by score, corpus size and then tag name, so "single source truth", "staged" and "argument option parser flag" resolve without an extra `tags` round. Tests cover each alias, the pattern fallback with competing patterns, and the equal-count tie-break. Package gate: 698 passed, 4 Windows skips, 0 failures, 100 % functions and lines.
* **Documentation alias and a corrected gap claim:** Pi-Luna retrieved `document-public-api-contracts` (`write-technical-prose` / `technical-writing`), so the earlier statement that the corpus had no API-documentation instruction was wrong; the failure was retrieval. "API documentation endpoint contract" resolved to `write-a-design-contract` through the word "contract", so the alias `documentation -> write-technical-prose` now resolves that intent. The corpus check still reports 2,510 instructions and zero issues; package gate 697 passed, 100 % functions and lines.

* **Curated alias for completion verification:** `--for` resolved "completion verification" to `build-verification-harness`, because "verification" stems to `verificat` while `verify-work-results` keeps `verify`. The alias `verification -> verify-work-results` now participates in resolution with a strong weight and can introduce its target into the candidate set; the query resolves to `verify-work-results` / `verification-before-completion`. Package gate: 697 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Luna switched to the Pi provider:** The same six-intent task ran as `pi`/`openai-codex/gpt-6-luna` (thinking high). It completed with nine IDs, one successful `get` (13,978 bytes), applicability and obligations confirmed, and 22 shell commands in 67 s. It hit the tag-as-ID error once and recovered from the printed hint, which the Codex runs did not. Its decision and verification picks were still generic (`keep-a-decision-trail`, `build-a-project-verification-harness`), so `--for` now breaks equal scores by the earliest matched query term: "endpoint deprecation fix decision" resolves to `decide-on-deprecation` instead of the more frequent decision-trail capability. Package gate: 697 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Codex cycle with the embedded procedure:** With one focused `--for` per intent, the Codex run explored all six parts instead of two to three commands, but still passed capability and pattern tags into `get` as if they were instruction IDs. The `get` hint had pointed to `search --query`, which `search` itself rejects; it is now dimension-specific (`search --capability <tag>`, `search --pattern <tag>`, or `tags --query <alias>`) and is included in the message because `get` prints only the message. Package gate: 697 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **Complex cycle run with Luna through the Codex provider:** Both Codex runs (`codex`/`gpt-6-luna`) failed the six-intent task: two or three shell calls, guessed tag names such as `root-cause-diagnosis` and `api-deprecation`, and no final retrieval. DeepSeek completed both runs with ten IDs covering all six parts, using four and six searches and reading 144-215 rows. Two guards were added from the evidence: `--for` rejects more than eight terms and asks for one focused call per intent, and an unknown capability or pattern tag now points to `tags --query`. The corpus still has no instruction for authoring a public API reference, so the documentation part is covered only indirectly in every session.

* **Complex six-intent cycle:** A new task spanning diagnosis, deprecate-vs-fix, consumer migration, observability, API documentation and completion verification was run twice per model. Three of four sessions covered all six parts; one Luna session mislabelled diagnosis and decision instructions as documentation and verification, which confirms that a model's own coverage map is not evidence. The corpus has no instruction for rewriting a public API reference, so the documentation part is the thinnest in every session and remains a content gap. Long task sentences also diluted `--for`, which matched a generic word ("for", "changed") instead of the intent; the resolver now drops English function words, and `SKILL.md` and `--help` say to run one focused `--for` per intent with 3-6 terms and up to six searches. Package gate: 697 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **`--for` resolver corrected after the fourth blind round:** The first resolver scored words from tag descriptions, so "option" resolved to ideation and "fix" to review-feedback in three of six first passes. It now scores only capability tag names, weights rare terms above generic ones by inverse document frequency, breaks ties by corpus size, and returns an explicit no-match error instead of guessing; `stemToken`/`tagTokens` are shared from the catalog owner. Tests cover review, consumer migration, debugging and the option/parser false positive. Package gate: 697 passed, 4 Windows skips, 0 failures, 100 % functions and lines.

* **One-call retrieval and a wider first page:** `search --for "<terms>"` now resolves a capability and its most frequent pattern from the dictionary in a single call and prints the resolved tags on stderr, so the separate `tags` step disappears; explicit `--capability` or `--pattern` still override either dimension. The default page grew from 10 to 20 rows, which covers the common case where the decisive instruction sat on page two. `SKILL.md`, `--help` and the skill-contract test describe the new first pass. Package gate: 697 passed, 4 Windows skips, 0 failures, 100 % functions and lines, typecheck 46 files.

* **Retrieval hint follow-up:** The pagination line now says the next page continues the same search, `SKILL.md` and `--help` state that a page is a sample rather than a ranking, and `search --query` explains that free text belongs to `tags --query` and that `search` filters by capability or pattern. These close the two frictions the second blind round exposed; package gate: 696 passed, 4 Windows skips, 0 failures, 100 % functions and lines, typecheck 46 files.

* **Retrieval workflow optimised after a six-session trial:** Two models, three task types and six independent sessions exposed four avoidable costs. `tags` now reaches canonical tags from natural word forms through token stemming and curated aliases (`debugging` and `diagnose` to `debug-root-cause`, `pr-review` to `review-code`, `deprecate` to `decide-on-deprecation`). `search` accepts the namespaced tags printed by `tags` instead of rejecting them. Search output defaults to ten rows with an explicit `next: --offset 10` hint and a `refine` line, and `--all` lifts the default. `get` now explains when an unknown ID is a capability, pattern or alias and reports the bundle size against the 64,000-byte cap on stderr. The `--help` entry point starts with the three-command workflow. Package gate: 695 passed, 4 Windows skips, 0 failures, 100 % functions and lines, typecheck 46 files, corpus 2,510 with zero issues.

* **Policy-alternative tag collision fixed:** A live-corpus audit of the shipped workflow found that `approval-policy-gate` was carried by 32 instructions and `approval-policy-proceed` by 3, while the group declares one instruction each. Because the reader binds a group through pattern tags, a user choosing `proceed` silently made 31 legitimate rules unretrievable: `get ask-before-you-overwrite-a-hand-written-document` failed with a profile conflict. The two declared instructions now carry dedicated `approval-policy-choice-proceed` and `approval-policy-choice-gate` tags, the profile alternatives use those IDs, and the old tags remain plain topics. `check-corpus` now rejects an undeclared carrier of an alternative tag for any multi-alternative group (`CORPUS_PROFILE_TAG_UNDECLARED_CARRIER`), with a RED-verified test. Verified live: the plain gating rule is retrievable under the proceed policy and the topic search returns 31 rows.

* **Step H paused and split into a separate scope:** The owner paused the D14/D15 content extension and moved it out of the active queue. `next-actions` now lists the five blocking owner decisions — Wondelai admission, the size of the subset, the CSV decision, the typed resource families and the packet sign-off — and the acceptance document records that AC-47 to AC-59 stay open because admission and rights are undecided, not because of a code gap. The active work continues on the existing corpus and its shipped scripts.

* **Step E acceptance audit (AC-25 to AC-44):** Reconciled the Step E criteria against the current suite and corpus. AC-25, AC-26, AC-29 to AC-33, AC-35, AC-36, AC-38, AC-40 to AC-43 now carry component evidence: idempotent setup and managed-block preservation, the 20-instruction/64,000-byte boundary including multibyte and dependency overflow, profile-aware compose and warmed-cache rejection, corpus/map identity and digest checks with zero live issues, digest-bound explain evidence, the path-independent catalog id, role/product/condition search filters, append-only attribution plus foreign-target conflict for the Standalone last-write rule, the delegation boundary, and 22/22 declared pairs. AC-27, AC-28, AC-34, AC-37, AC-39 and AC-44 stay open with named reasons: no host-capability probe, the Node clause not exercised, no risk classification, no UI acceptance state, no full-text index and no automated severity scan.

* **Deno removed from the shipped-script contract:** The owner removed Deno as a supported runtime for the code shipped in the skills. NFR-02, SR-63, the product AGENTS instructions, the queue constraint and AC-28 now state Bun and Node only; AC-28 keeps its Node clause open because external `node` execution is forbidden in the repository checks and is therefore not exercised. Historical receipts that recorded "Deno unavailable" stay bound to their inputs.

* **Task override, light depth and carrier parity:** `vp-setup` now records a task-scoped override in `task_override` with its previous active value, applies it to that task's effective groups, and strips it from every persisted carrier, so the permanent profile stays byte-identical. A product-policy group, an unknown group or an unknown alternative is rejected. A test proves `flowLevel: 'light'` keeps exactly the same policy groups, unresolved set and verification block as `full`. `readProfileBlock` was exported and a test proves the standalone managed block parses to the same schema-valid profile as the runtime `.vida/vp-profile.json` and the host-shim `vida-project-profile.json`. AC-16, AC-18 and AC-19 move to component evidence; `.vida/project.yaml` stays deferred to the cutover. AC-17 closes on the identity and alias mechanism, with semantic immutability recorded as a review rule.

* **AC-01 to AC-15 reconciled, and AC-02 completed:** Audited the first nineteen acceptance criteria against the current suite instead of the placeholder evidence. AC-01, AC-03 to AC-15 now carry component evidence from the named tests (`catalog.test.ts`, `catalog-cli.test.ts`, `check-corpus.test.ts`, `frontmatter.test.ts`, `skill-contract.test.ts`) and the live 2,510-instruction corpus. AC-02 exposed a real gap: no validator rejected a canonical tag that is not a two-component kebab tag. Added `CORPUS_TAG_SHAPE_INVALID` to `check-corpus` with a focused RED-first test, so AC-02 also closes on component evidence. AC-16 (task-scoped override), AC-17 (stable-ID semantics), AC-18 (Light level) and AC-19 (cross-carrier profile read) remain open with their existing gaps.

* **D16 completion audit — AC-63 to AC-69:** Verified the remaining D16 clauses against real evidence. Converter batches are covered by the `prepared-convert` suite (staging without writes, single apply, existing-ID-only publication, capability/CAS binding, stale/partial/unknown fencing) and by the completed 2,510-ID migration. The frozen baseline/prototype/40-ID treatment is retained under `baseline-prototype-root-r3` with `frozen-contract.json`, `inputs.json`, `baseline.json`, `prototype.json`, `REVIEW.md`, `trial-dispositions-r1.json` and the `quality.json`/`timing.json` receipts, whose per-query results are explicitly `INCONCLUSIVE` rather than a speedup claim. The compact retrieval clauses are covered by the named CLI tests plus executed `tags` and `search` examples; no-facet search returns 2,510 after migration. AC-63 through AC-69 move to component evidence. The only remaining D16 step is a v1.2 re-binding of the frozen trial before any new matched-comparison claim.

* **D16 corpus audit:** Measured the migrated corpus directly: 2,510 unique IDs, all v1.2; 2,420 classified and each declaring at least one domain (790 multi-domain, 24 form/domain combinations) and 90 unclassified with reasons; domain counts engineering 1,512, operations 1,071, research 281, design-ux 179, product 170, business 58; no approach assessments. Browse derives those groups from the single listing, no-facet search returns 2,510 and `--domain engineering` returns 1,512. AC-60, AC-61 and AC-62 move to component evidence; AC-63 (converter-owned metadata batches) and AC-64 (the frozen 40-ID treatment) remain open. The earlier "form only / no domains" statement was wrong and is corrected in D16 and in the migration-reconciliation entry above.

* **Artifact reference index and scope gate:** Added `skills/vp-mode/scripts/artifacts.ts` and the `artifacts append|index|verify` CLI, with one append-only `artifacts.jsonl` per product. An event is either a first artifact or an explicit update of an existing one; the store rejects an unknown update target, a changed digest under the same revision, a malformed path and a corrupt store. `verify` reports presence, format and digest separately from a supplied semantic judgment and reports completion only when both pass. The findings writer now accepts an optional scope decision: `beyond` requires a non-empty permission request and `within` forbids one. AC-20, AC-21 and AC-23 move to component evidence; AC-22 stays partial and no real store, host acceptance or Runtime acceptance exists. Package gate: 684 passed, four expected Windows skips, zero failures, 100 % functions and lines, typecheck 46 files.

* **Owner decisions applied to the corpus:** `Deprecated` is now an explicit ADR status that stays readable and unlocked (`lock-only-an-accepted-architecture-decision`, revision 3). The context-degradation pair is now the `context-degradation-policy` user-decision group with the alternatives `context-degradation-signals` and `context-degradation-measured`, so an unresolved policy asks for a choice before the exclusion fires; the pair keeps its declared exclusion and both instructions stay unchanged in substance (revision 5). The `approval-policy` marker stays a topic tag and group membership comes from the profile alternatives; the D12 §4 wording is accepted as written. SR-25, SR-26, BR-13, D8 and the next-actions owner-decision record were reconciled; corpus check reports 2,510 instructions and zero issues. No acceptance criterion changed state.

* **Documentation consolidated to one source:** Deleted the superseded `task-plan-step-c.md`, `task-plan-step-d.md`, `task-plan-step-e.md`, `catalog-design.md` and `implementation-plan.md`. Before deletion the live content moved to its single owner: the E5a/E5b host target table, the forward stages, the quality-gate boundary and the risks now live in `next-actions.md`; the CAT-D deferrals stay in `traceability.md`; the H2/H3 resource contract stays in `task-plan-step-h.md`; the four open owner decisions stay in `.agent-archive-20261113/work/vp-next-steps/WORK.md`. The closed step plans and the stage narrative remain readable in Git at commit `04a9a1ee`. README sections 11-12, the bundle index, the traceability matrix, SR-01/SR-79, AC-45, BR-Q2, D3, D10-D13, REQ-D3-D8 and VP-5/VP-6/VP-7 now point at the surviving owners. No rule, acceptance state or evidence binding changed; the deleted files held no accepted task ID, decision, acceptance criterion or receipt locator that was not already owned elsewhere. The bundle now reports 30 concepts, down from 35, with no OKF failures or warnings.
* **Package coverage gate:** Added characterization tests for the uncovered `explain` CLI projection (source-bound digests with and without an effective profile), the repository-relative `local_root` resolution and the converter's non-v1.2 overwrite refusal; each was verified against a deliberate production mutation and the source bytes were restored exactly. With owner approval the unreachable duplicate profile-refresh guard in `validateCanonicalPolicySelection` was removed. Current package gate: 659 pass / 4 skip / 0 fail, 100 % functions and lines, strict typecheck 44 files, corpus 2,510 instructions / 0 issues, OKF 35 concepts / 0 failures. Repository Knip remains red on four `packages/agent` research files and is outside this scope; Step F, G and H gates are unchanged.
* **Migration evidence reconciled to one state:** D16, next actions, Step H, the implementation plan and the README now state the same current facts: the clean cutover to VPInstruction/v1.2 covers all 2,510 instructions; 2,420 are classified and each declares at least one domain, 90 carry an explicit unclassified reason, and no instruction carries an approach assessment. The earlier "form only / no instruction_domains" wording in this entry was wrong and is corrected by the 2026-10-30 D16 audit entry. The gate receipt is 693/693 functions and 5,402/5,402 lines (659 passed, 4 expected Windows skips, 0 failures, seed 20261019). Earlier 467/3,874, 533-test, 547-test, 564-test and 598-test results remain historical and bound to their inputs; AC-60–AC-69 state is tracked in the acceptance document.
* **D16 corpus migration:** Migrated all 2,510 instructions to VPInstruction/v1.2 through reviewed batches. The final converter receipt reports strict corpus validation and zero remaining; a separate corpus check reports 2,510 instructions and zero issues. The final runner's native exit was observed as code 0. Historical snapshot and process-custody gaps remain open; this does not establish rights, release or Runtime acceptance.

## 2026-10-29

* **Read-only migration-plan evidence:** Added bounded plan mechanics and focused fixture tests. Semantic review, independent review, Root authorization, runtime acceptance and lifecycle fences remain separate.

## 2026-10-28

* **Packet counter and evidence correction:** The proposal checker labels declared-counter bases and checks available saved-hash and catalog-order claims; comparisons without their required basis remain unchecked. An optional pinned r1 input checks proposal-wide r1-to-current-capture drift separately from saved r2-to-current and selected current-file drift. The earlier focused coverage command replaced `packages/powers/coverage/lcov.info`; its previous bytes were not retained and cannot be recovered from that file. The replacement is focused evidence, not package coverage. Independent review, package gate and historical custody remain open.

* **Proposal packet mechanics:** Added `scripts/packet.ts` and focused tests for read-only proposal validation, slice selection, parser roundtrips and explicit mismatch reporting. It does not establish semantic review or an atomic snapshot; declared scope and optional report/delta checks remain explicitly bounded. Independent final Source review and package acceptance remain open.

* **Approach selector review repair:** Check approach compatibility after inactive-dependency profile substitution and exclude declared contradictions before candidate-specific profile negotiation. Explain retains excluded candidate decisions; browse remains descriptive. Current reader/checker are v1.2-only; corpus migration and current-Source acceptance remain open. Earlier 598-test and real-corpus evidence remains historical.

* **Approach selector slice:** Added task-local approach selectors and metadata-only explanation to the catalog and CLI. Declared disjoint values exclude discovery candidates and reject required or dependency conflicts; uncertain and unassessed records remain visible. Profile policy, declared exclusions and bundle bounds remain authoritative. The canonical corpus remains on legacy markers and requires a separately qualified v1.2 converter and migration before real-corpus retrieval can succeed; no delivery or Runtime acceptance is claimed.

* **Profile guard integration in progress:** Reject noncanonical effective profile groups and duplicate source group/alternative ownership; report forbidden product-policy selection as a policy conflict. Synthetic checker tests pass. Catalog tests expose seven fixture/expectation failures requiring reconciliation; v1.2 reader and corpus conversion remain open. No package or Runtime acceptance is claimed.

## 2026-10-26

* **Compact retrieval acceptance reconciliation:** Independent combined and exact repair reviews are READY with zero Critical/Important findings. Four Minor corrections are closed; the existing first-carrier dependency substitution remains an explicit deferred Minor. Root verified current Source and receipt bindings and reconciled AC-65–AC-69 as verified for the CLI/library/skill contract. The qualified evidence is 598 passing tests, one expected Windows skip, zero failures, unchanged exact coverage gates, typecheck/Knip/corpus/documentation checks, 24-query parity and real-corpus CLI exercises. Source publication uses only the scoped product allowlist. The frozen classification trial/full rollout, donor rights/fidelity/admission, installation and Runtime acceptance remain open.

* **Retrieval review corrections:** Independent OpenCode Go review accepted the combined Source delta with zero Critical/Important and five Minor findings. Root clarified snapshot data/schema ownership versus the fixed canonical methodology policy, added a snapshot-policy override rejection test, replaced incidental substring checks with complete-line obligation checks, corrected findings help operands and reconciled D16 decision counts. The two behavior defects were reproduced before correction. Fresh package coverage passes 598 tests, one expected Windows skip, zero failures and 2,882 assertions; LCOV records 613/613 functions and 4,917/4,917 lines under unchanged thresholds. Typecheck and Knip pass; the real-corpus retrieval exercise passes again. The existing first-tag-carrier dependency substitution remains a deferred Minor, with current declared-policy nonactivation distinguished from future/synthetic reachability. Exact-input repair review and acceptance reconciliation remain open; no donor, classification, installation or Runtime milestone is implied.

* **Compact retrieval Source qualification:** The CLI now uses one multi-value query/selector occurrence, unique ID-plus-description discovery rows, profile-aware search and one compose-backed multi-ID text response. It preserves literal bodies and missing applicability/output obligations, required dependency closure, declared conflicts, current profile errors and the 20-instruction/64,000-body-byte limits. vp-mode and README explain evidence-based routing and separate review from write authority. Root reproduced the missing behavior with 15 failing CLI tests, integrated Luna's bounded proposal, repaired the disclosed typing/help/fixture defects and reconciled the existing skill-contract tests. The current canonical coverage run passes 595 tests, one expected Windows skip, zero failures and 2,872 assertions; LCOV records 611/611 functions and 4,913/4,913 lines with unchanged thresholds. Typecheck, Knip, corpus validation and 24/24 frozen metadata queries pass. A real-corpus smoke returns two unique source texts and atomically rejects an invalid later ID and declared opposite rules. Task 2's independent OpenCode Go review is READY with four Minor findings addressed by Root; combined current-source review and AC-65–AC-69 reconciliation remain open. Failed checks and provider attempts remain retained. No full-corpus classification, donor admission, speedup, installation or Runtime acceptance is claimed.

* **Compact retrieval implementation authorized:** The owner requested completing CLI/library/skill improvements before further donor work and authorized per-validation free-first routing with one paid DeepSeek V4.1 Flash fallback on provider refusal. BR-24, SR-93 and AC-65–AC-69 now state the compact workflow, batch text/atomic-error contract and retained profile/opposite-rule authority. Library metadata/exact get APIs and the frozen facet trial remain unchanged. This is contract integration ahead of implementation/review, not a code or acceptance result.

* **Retrieval plan refinement:** Updated the queue and derived implementation plan for explicit vp-mode task-to-tag routing, multi-value CLI flags, unique ID+description lists, checked multi-ID text retrieval and declared opposite-rule handling. The plan separates compact CLI delivery, optional measured BM25 ranking and the unchanged frozen facet trial/full-corpus rollout. It records Root's static trial-tool blockers and the selected Beam provider's quota limitation; no code, skill activation, test, ranking, corpus migration or independent acceptance is claimed by this planning update.

* **D16 converter milestone:** Added converter-owned metadata preparation for 1–25 existing instructions with exact source hashes and bound classification/policy evidence. The existing publication/recovery owner remains the single writer; donor eligibility and the apply/reconcile bodies are unchanged. The shared tool closure now binds the facet helper and v1.1 schema. Tests cover BOM/CRLF/Unicode body preservation, unchanged provenance/map/other metadata, revision/digest changes, domain-set no-ops, stale contexts, independent review binding and interrupted writes. Legacy conversion refuses to erase existing v1.1 classification. The canonical coverage alias passes 564 tests, one expected Windows skip, zero failures and 2,577 assertions; LCOV records 577/577 functions and 4,635/4,635 lines with unchanged thresholds. Typecheck (37 files) and knip pass. Beam accepts the exact converter delta as READY_FOR_CONVERTER_SOURCE_DELTA; Root corrections, failed intermediate receipts and final input bindings remain in the existing instruction-organization work directory. Actual 40-ID treatment, full rollout, rights/admission, installation and Runtime acceptance remain open; the corpus/catalog/map are unchanged.

* **D16 reader milestone:** Added strict VPInstruction/v1.1 dispatch alongside unchanged legacy v1, whole-record classification states, optional form/domain/status filters, deterministic active-only browse and opt-in strict facet coverage checking. Existing search/get/compose payloads and dependency/limit behavior remain. Root reproduced a failing classified-status query before implementation and a passing result afterward; all 24 frozen old-query metadata outputs match. The canonical coverage alias passes 547 tests, one expected Windows skip, zero failures and 2,463 assertions; LCOV records 557/557 functions and 4,438/4,438 lines under unchanged thresholds. Typecheck (37 files), knip, formatting and the 2,510-instruction corpus check pass. Beam reviews the reader as READY_FOR_READER_SOURCE_DELTA and the 40-item model-classification ledger as READY_AS_MODEL_CLASSIFICATION_TRIAL_LEDGER. Original failed receipts and final Source bindings are retained in the existing instruction-organization work directory. Converter tool closure/preparation, actual 40-ID treatment and full rollout remain open; corpus/catalog/map bytes are unchanged. No donor admission, rights clearance, speedup, installation or Runtime acceptance is claimed.

* **D16 instruction organization:** The owner authorized stable canonical IDs/files with independent form/domain metadata. BR-24, SR-92 and AC-60–AC-64 now define strict VPInstruction/v1.1 dispatch, optional filters, generated browse, converter-owned metadata-only publication and a reviewed trial before full rollout. Root captured the 40-ID old-code baseline (30 fresh-process runs, 2,400 warm calls) and three-structure prototype; independent Beam review is READY_AS_OLD_CODE_BASELINE_AND_STRUCTURE_PROTOTYPE. Evidence is retained under packages/powers/.tmp/panel/donor-migration-architecture-20261025/instruction-organization-20261026/implementation-r1/. Production code, treatment, full-corpus migration and package qualification are pending; no speedup, admission, installation or Runtime acceptance is claimed.

* **Owner-selected H1 carrier boundary:** Step H now accounts for 60 out-of-carrier journey files as excluded copies: 30 under the declared mirror root and 30 at donor clone root. Migration uses only the existing carrier; its 421 Markdown files, 30 journey exclusions and 391 candidates remain unchanged. Bounded metadata and independent byte-identity reviews account for the three 30-path location sets. Additional or changed locations require explicit disposition. The queue now distinguishes published Source tooling and ten-source held preparation from the still-open admitted pilot. This resolves the conflicting zero-outside wording without deleting files, selecting source text, clearing rights or admitting content. Frozen receipts retain their original policy bindings; current source-packet eligibility still requires reconciliation, human fidelity, rights and owner admission. No H2/H3, matched donor speedup or Runtime acceptance is claimed.

## 2026-10-25

* **Source publication preparation and H1 research reconciliation:** The reviewed publication closure contains 40 Powers paths: 29 migration/coverage files and 11 necessary Bun/Step-F prerequisites. The G queue now labels its existing `fafb401` binding as historical and unsent; changed reader/CLI bytes require rebinding before any handoff. H1 research records ten source-bound raw captures and exact pinned README/LICENSE identity, with zero complete source packets and all rights/fidelity/admission gates open. The prior eight-file rights cohort is distinct; only byte-identical LICENSE evidence is reused. No donor content, canonical ID, legal clearance, request send or Runtime acceptance is introduced by this reconciliation.

* **Coverage qualification:** The canonical Powers `test:coverage` alias on Bun 1.4.4 exits 0 with 533 passed, one expected Windows skip, zero failures and 2,360 assertions across 17 test files (seed 20261019). Retained LCOV records 535/535 functions and 4,225/4,225 lines under unchanged 1.0 thresholds. Typecheck passes 36 files. Independent Source/test delta reviews are READY; Root resolved their remaining typed-error assertion Minor and reran the full coverage gate. Earlier nonzero coverage receipts and manifest inventory timeouts retain their original outcomes. This milestone does not establish real donor admission, rights, matched donor throughput, delivery or Runtime acceptance.
* **Refactor:** Manifest generation validates targets into a closed type and delegates collision checks, exact output-key membership, byte ownership and ordering to one output collection owner. Native receipt framing uses a checked scalar u32 length encoder, preserving the existing byte format and typed overflow error. Real boundary/recovery tests remain; no safety guard or untrusted caller-plan validation was removed. Findings fault helpers restore the saved filesystem namespace and preserve both primary and cleanup failures, including thrown undefined.

* **Correction**: SR-80 / AC-46 manifest preflight now resolves the ownership ledger from the package root. It previously checked `.tmp/.tmp/vp-manifest-ownership.json` while reading `.tmp/vp-manifest-ownership.json`. Two native directory/junction regressions failed before the one-line correction and passed afterward; foreign bytes and absent generated outputs were verified. The manifest coverage lane still has open coverage gaps and an observed inventory-test timeout; this correction does not close the package gate.

* **Package coverage continuation and canonical-policy cache correction:** The owner requested continued work on the remaining package gate. Root assigned isolated catalog-CLI, findings and manifest-formation test contours, retaining Source integration and final measurement. Additional native-boundary tests cover denied/unreadable inputs, publication conflicts, rollback evidence and CLI exit handling. Audit/corpus entry adapters preserve command/exit behavior while making the real bootstrap dispatch callable. The converter staging IO no longer exposes an impossible remove operation; owned legacy removal remains. Seven warmed-cache negative cases reproduced stale canonical-policy reuse; the catalog now fingerprints the exact profile/schema byte pair and validates replacements before reuse, failing closed on read/parse/schema errors (SR-25/AC-29). Thresholds stay 1.0. Intermediate module and suite receipts remain bounded evidence under the existing donor-migration work directory; final package qualification and independent review are still pending. No source admission or real donor speedup is claimed.

* **Source-packet and prepared-converter tooling:** Added strict Markdown capture, exact codepoint/byte locators, immutable artifact validation, per-source selection, stage-specific evidence binding and cooperative Root admission handles. The existing converter now compiles bounded staged batches, retains before-images, verifies exact-plan review and preimages, serializes its writers, and fences interrupted effects until explicit quiescence/reconciliation and a new plan. Both directions of source/spec provenance are checked; merged contribution locators survive reconversion and subsequent splits. Public conversion signatures and sequential partial success remain; the in-process CLI test harness no longer leaks exit status, with native subprocess exit verification retained. Fixture-only ten-source publication and six-file frozen mechanical compatibility pass. Real ten-file capture remains HOLD, not an admitted H1 pilot. Whole-package coverage remains open under the unchanged 1.0 thresholds; no donor throughput, admission or Runtime acceptance is claimed. Exact tests, independent review and Root adjudication are in the existing donor-migration-architecture-20261025 WORK/evidence directory.

* **D14 product/business scope and donor migration contracts:** The owner requested product/business guidance and implementation of the Beam Free/Root-reviewed migration plan. Existing D14, research, BR-22, SR-81, AC-47 and Step H now record that scope without admitting any source. SR-88–SR-91 and AC-56–AC-59 define strict Markdown identity, stage-specific evidence, Root admission, prepared publication/recovery and matched measurement. Journey exclusions, rights gates, ten-distinct-file H1 pilot and H2/H3 prerequisites remain. Synthetic component baseline and execution receipts are retained in packages/powers/.tmp/panel/donor-migration-architecture-20261025/. No donor throughput, rights clearance, corpus admission or Runtime acceptance is claimed.

## 2026-10-23

* **Bun 1.4.4 adoption:** The owner requested the product-local upgrade. `packages/powers/.bun-version` now selects 1.4.4; the Agent package pin and active 1.4.3 donor producers retain their identities. Type checking uses the built-in `bun check --no-script`; `format:check` checks only package JSON and Bun TOML metadata with `bun fmt --check --no-script`. Corpus, instruction and retained-receipt bytes are excluded from automatic formatting. New coverage uses 1.4.4's corrected counters with unchanged 1.0 thresholds; historical 1.4.3 receipts remain historical. Exact commands and outcomes are recorded in `.tmp/panel/bun144-adoption-20261023-144/`.

## 2026-10-22
* **Owner decisions D14/D15 and Step H plan:** D14 accepts one bounded engineering/UX instruction pack; D15 accepts selected typed reference families by exact ID in the same catalog and a later phase. Business, marketing and unresearched domains remain out of scope. BR-22, SR-81–SR-87, AC-47–AC-55, catalog design, traceability, implementation-plan Stage 10, next-actions, package/root summaries and the existing work record now link to the draft Step H plan. Current v1 decision refusal remains four codes; applicability-unresolved is future H2 only. The Wondelai carrier has 391 candidate Markdown files after the journey-file exclusion, not 391 admitted instructions. M3.1 R2 estimates are attributed in catalog design; 1,434 CSV rows and 391 Markdown files are distinct source units, and 4,331 is the listed resource-category total (the prior 4,523 figure is not verified). No new source content, rights clearance, implementation or Runtime acceptance is claimed. Research and review hashes: DECISION-r2 c0d09d203f8af86807f8381eec2e5f90bf8ea8144246e65652bee900c4840946; M3.1 R2 REVIEW d16d526824a89f60d6d05ad89e352a0ea7ae244956d2c1c9686df7f64b8e9aa2.
* **M31 documentation correction and native formation status:** `.54` formed 5,233 local scratch outputs; Muse and Antigravity payload maps each contain 2,615 files with equal paths, bytes and SHA-256 values. Fixture build/check exited 0 with zero additional writes/removals and unchanged source inventory. Muse catalog is `MANIFEST_MUSE_CATALOG_NOT_READY`, `marketplaceWritten` is false, and the default production check exits 1 with `MANIFEST_INPUT_MISSING`; production input/output, host installation and publication remain absent. `.60` full tests passed 411 with one Windows skip and typecheck passed 29 files; coverage failed at 466/467 functions and 3,865/3,874 lines, and Knip failed on one external-binary `attrib` issue. The owner later reported `.65` as READY for `.62` CODE+EVIDENCE with no code blocker; final tests, full coverage, typecheck and Knip rerun remain pending, so the package is not PASS. The `.66` package-local probe later reported the `.65` review absent; task `.69` records the correct root path and preserves the raw probe receipts. Documentation corrections remove the unimplemented inheritance/override claim, correct UTF-8 byte-accounting text, add the `packages/powers/` repository tree entry, reconcile E5/G/AC-45/46 status, and relabel VP-5's duplicate heading. Receipts: `.tmp/panel/native-formations-implementation-20261022-54/final-handoff.json`, `.tmp/panel/frozen-final-gates-20261022-60/receipt-summary.json`, and `.tmp/panel/m31-doc-corrections-20261022-63/`.
* **M3.1 documentation correction .69:** The `.66` preflight and check summary searched under `packages/powers/.tmp` and falsely reported `.65` absent. The receipt is at root `.tmp/panel/final-gate-repair-validate-m31-20261022-65/REVIEW.md` (21,927 bytes, SHA-256 `0797f85116ba9a7a37daeff6d80611add144691f8899e634bd300af23b7cc658`). Its `.62` repair CODE+EVIDENCE READY verdict is not a package PASS or E5b approval. The `.67` writer receipt is terminal and remains `NOT_CLOSED`; exact numeric results are in WORK and the immutable `.67` receipts. This correction packet reconciles the D14/D15 catalog block, traceability, decision inventory, donor count, status and target-layout wording. Production input, Muse digest, host/public/legal and Runtime gaps remain; H0 is not closed.
* **M3.1 `.70` numeric evidence review:** Independent review marks the `.67` packet READY as an evidence baseline with 0 Critical, 0 Important and 2 Minor receipt-wording findings. Numeric gates and Source binding are valid; review observed 0 non-Markdown drift, only the eight concurrent `.69` Markdown edits. `.67` remains `NOT_CLOSED` with `packagePass: false`, and no package/product/release or Runtime acceptance is established. M1 clarifies 2,617 package files plus one fixture-only input, not 2,618 package files. M2 confirms no separate 100% statement-coverage claim because Bun emitted no statement counter; no new experiment was run. The `.69` eight Markdown edits invalidate prior OKF/changed-Markdown receipts and native mirror parity on exactly those eight paths. `.69` reran focused OKF (38 docs, 34 concepts, 0 failures/warnings), changed-Markdown (8 docs, 89 links, 0 failures), and `git diff --check` (exit 0). Focused checks pass; H0 independent documentation acceptance and final formation parity remain pending. No fixture refresh occurred. Review: `.tmp/panel/frozen-final-gates-validate-m31-r1-20261022-70/REVIEW.md`.
* **Update**: A ninth donor is **registered, not processed** — `wondelai-skills` (`https://github.com/wondelai/skills`, pinned at `c172996495bed0fcd26896a9416b2093fd7073f0`, MIT, `LICENSE`, 1636 files) in `donors.yaml`, with the carrier set scoped to `content_path: plugins/wondelai-skills` (421 `.md` files, every one distinct; the same skills also ship at the repository root and under `plugins/<collection>/skills/`, and `.claude/.cursor/.windsurf/.pi/.agents` are symlink mirrors — those copies are not carriers). The role is `candidate-methodology-donor` with `status: registered-not-processed`: the research still names seven methodology donors and one format reference, the selection phase (D) has not run, and no instruction carries this donor, so the "seven methodology donors" invariant of `tests/donors-manifest.test.ts` is unchanged. The repository holds 65 skills (14 of them guided journeys that orchestrate the other skills and keep their own state in `docs/`) whose material is derived from published books; the journeys and the case-study files state no norm of their own and are not candidates for the corpus. `NOTICE` records the attribution in advance. Research only in this session: no instruction was written, `catalog.json` and `corpus-map.json` are unchanged, and no legal clearance is claimed.
* **Clarification.** `README.md` section 7 now assigns plugin installation to the host marketplace once a qualified artifact is available (D4b). It states that `vp-setup` writes local project profile files after installation and leaves installed-agent package files unchanged (SR-57). The source CLI and local setup instructions do not establish a public marketplace artifact or a production install receipt. Focused checks and input hashes are in `.tmp/panel/install-doc-fix-20261022-55/`.
* **Canonical integration:** E4 docs now specify package-owned profile validation and refresh-first Standalone `--profile` use; compose measures only selected `content` after filtering, active replacement and dependency closure, with whole-result 20/64,000 UTF-8 limits. D8 retains `.vida/project.yaml`; current Agent config has no VP reader and setup JSON files are bridge exports. F/G status records the `.35` absence-only RED, open F criteria, and the unsent G draft with E4-only final hash binding. E5a is independently READY after `.49`, while full gates remain open. The owner-approved Muse and Antigravity layouts are recorded. The `.47` proposal / `.50` review-in-progress status and no-formation statement are a historical pre-`.54` snapshot; they refer to production output and host acceptance, not local fixture formation. Muse docs require `package_sha256` from the install command but specify no digest algorithm; no install was run. M31 R3 endpoint was unavailable; DeepSeek free quota was exhausted; the `.49` verdict is attributed to the owner handoff. Focused receipts: OKF 31 concepts, 0 failures/warnings; Markdown 19 documents, 116 local links, 0 failures; `git diff --check` exit 0. Receipts: `.tmp/panel/canonical-integration-20261022-48/`.
* **Update**: E5a ROUND2 fixes Codex compatibility `skills` to the scaffold string, adds the Claude marketplace description, validates both selected `SKILL.md` resources from the package root before writes/checks, and makes read-only `--check` reject invalid ownership and retained transactions without changing bytes. The ledger filename is versionless and the transaction guard uses its declared path. Fixture skills are synthetic; no skill payload is copied. RED: 13 pass / 12 fail with the builder source unchanged; focused GREEN: 26 pass / 0 fail / 189 assertions; focused builder + schema coverage: 44 pass / 0 fail / 311 assertions, 100% functions and lines. Windows rollback injection ran; non-Windows runs explicitly skip it. Raw receipts and bound hashes: `.tmp/panel/e5a-format-check-fixes-20261022-39/`. E5b targets, owner inputs, package outputs, host qualification and public release remain open. M31 R3 endpoint was unavailable and the DeepSeek free quota was exhausted; neither produced an independent verdict. No E5 closure is claimed.
* **Research basis update**: the E5 target table now separates documented import/translation and fallback formats from native target generation and host acceptance. Official Muse docs define Codex/Claude marketplace import plus a package-tree digest that makes root `install.source: "."` self-referential (inference); Devin documents Claude/root manifest fallbacks; Kimi documents Plugin Builder conversion; Antigravity's plugin-root manifest, installation destination and schema/example mismatch are recorded. At that point, the owner layout choice remained open; no D10 decision or target variant had been made. Sources: [Muse marketplace](https://meta-models.github.io/muse-code-sdk/next/guides/plugins/concepts/marketplaces-and-updates/), [Muse compatibility](https://meta-models.github.io/muse-code-sdk/next/guides/plugins/concepts/compatibility/), [Devin](https://docs.devin.ai/cli/extensibility/plugins/overview), [Kimi](https://www.kimi.ai/help/plugins-and-skills/create), [Antigravity](https://antigravity.google/docs/plugins), [Agent Plugins schema](https://agent-plugins.org/schemas/1.0.0/plugin.schema.json). Format docs are not host acceptance.
* **Update**: **E5 manifest generation is bounded by native host formats and explicit file ownership** (`scripts/build-manifests.ts`, `config/vppluginmanifest.v1.schema.json`, `tests/build-manifests.test.ts`). Owner decision (F2, 2026-10-22): declare `vp-mode`/`vp-setup` via host skill paths, use portable `skills/` discovery, and keep `catalog.json` canonical through the CLI/SKILL without a catalog copy or vendor field. Local generation requires only selected-host metadata; D4b owner-supplied public-release metadata remains pending. The SHA-256 ledger regenerates/prunes only matching owned outputs, conflicts on foreign or changed files before writes, keeps check mode read-only, and fences unresolved transactions. Focused evidence: RED 10 pass / 8 fail then GREEN 20 pass / 0 fail / 167 assertions; scoped typecheck exit 0 in 26 files; `check-okf.ts` and 7-document check report zero failures; receipts under `.tmp/panel/e5a-review-fixes-20261022-31/`. Schema, builder, tests, fixtures and E5 docs are implemented; production metadata and generated package manifests, full Step E gates, host installation and public release remain pending. No E5 closure or host acceptance is claimed.
* **Update**: The living package documentation now reflects the processed eight-donor corpus, the current decision set and step E status (E1–E3 closed; E4 and E5 open). The package `NOTICE` records donor attribution metadata; legal review remains open. Stage 1 documentation reconciliation is recorded in `.agent-archive-20261113/work/vp-next-steps/WORK.md`; no implementation, delivery or runtime acceptance is claimed.
* **Update**: M3.1 Round 2 follow-up — the Standalone carrier precedence now matches `vp-setup` (`AGENTS.md` first, then `CLAUDE.md`, creating `AGENTS.md` if neither exists), and the README roadmap names E5's manifest schema, metadata inputs and owner-authorized package-build generator while leaving implementation and outputs pending; revisions for the eight changed concept documents were incremented. The original Stage 1 entry above remains historical; F1–F10 corrections remain in place. Focused check outputs and input hashes are captured under `.tmp/panel/stage1-postreview-20261022-19/`; independent final review and publication are pending. No release or Runtime acceptance is claimed.

* **M3.1 status correction .73:** The `.71` findings N1-N4 are reconciled in the Step H plan, roadmap, catalog design, implementation plan, next-actions and WORK record. The `.68` plan review applies to its pre-correction bytes; the `.69` M6 root README spelling change remains rejected. The `.65` receipt marks the `.62` repair CODE+EVIDENCE READY, not package PASS or E5b approval. The `.72` fixture proof applies to `.69` docs and no longer proves parity for the changed `.73` docs. H0 remains open; `.67` remains `NOT_CLOSED` with `packagePass: false`. No product code, Runtime behavior or acceptance changed.

## 2026-10-21
* **Update**: **The context-degradation pair carries the norm it had dropped** (`instructions/adjust-the-behaviour-to-the-context-degradation-signals.md`, `instructions/measure-the-context-and-start-a-fresh-session-before-it-degrades.md`) — the independent review of the repairs accepted the pair's declaration and its theme tag but not the two bodies, which had lost three constraints. **The tier identity** was cut: the two behaviour lines are the `DEGRADING` and `POOR` rows of the donor's tier table (`gsd-core/references/context-budget.md:38–39`) with their tier and usage columns cut, and the donor's "Emergency mode." cut with them, so a reader could not tell which action is the emergency one — while the instruction's own `artifact_contract_required_data` demands "the tier they indicate". The tier and the usage band are back, with the donor's own trigger action (`warn` / `auto` / `off`). **"Silent partial completion"** was cut (`context-budget.md:45`) while the instruction's own summary claims "skipped steps and partial completion"; the donor's three warning signs are back whole, each verifiable against its source line. **The header row of the three-band table** was cut (`commands/gsd/health.md:23`), and the instruction's `artifact_contract_verified_by` leans on "the band it falls into" and "the action the band calls for" — a table without a header cannot be read as a contract, so the header is back. Two names are neutralised, as D11 permits: the donor's `/gsd:pause-work` becomes "the pause-work checkpoint", and the `measure-…` instruction keeps its existing "a fresh session" for the donor's `/gsd:thread`. Two cuts are declared here and not in the body: the `PEAK` and `GOOD` rows of the tier table (the norm is the degradation response, and the two bands are contiguous), and the host configuration key `workflow.context_guard_mode` behind the trigger action (the three modes it selects are stated; the key that selects them is the donor's own configuration).
* **Creation**: **The corpus audit CLI** (`packages/powers/scripts/audit.ts` + `audit-report.ts`, tests `tests/audit.test.ts`) — the corpus audits that were run as throwaway scripts are now one read-only command with one option set: `map` (the processing map and the instruction provenance name each other — SR-66), `pairs` (an opposing pair is declared mutually and carries one shared theme tag — D12), `pair-agreement` (the D12 record and the corpus declare the same pairs), `pair-table` (the rows of the D12 table, regenerated from the corpus), `fidelity` (an instruction body carries the donor's own text — D11) and `specs` (a repair specification is consistent with the corpus it will be written into). **The output is bounded by default**: the terminal receives the counters of the report and the first rows of every section; `--limit <n>`, `--offset <n>` and `--filter <text>` choose the rows, `--summary` prints the counters only, `--all` prints every row, `--out <file>` writes the whole report to a file and leaves the terminal with the counters, and `--json` emits the report as JSON. The converter stays the single writer of the corpus files — the audit only reads.
* **Update**: **The map and the provenance now agree** (`scripts/audit.ts map` → `findings: 0`, from 258). The drift had **two** directions, and the evidence decided each one. **98 pairs** named an instruction whose body no longer carries that file's text — the repair dropped the provenance and `convert.ts` only ever appends an instruction id to a map record (`convert.ts:346`), so the map kept an id the instruction no longer supports; the map record drops it and its status follows the id count. **51 pairs** named a file whose text the instruction DOES still carry — the donors ship the same file under several names (`bmad-build/` and `bmad-build-auto/`), so the map named one sibling and the provenance the other; both references are true, so the instruction's provenance now names the file the map names. **85 pairs** named a file the instruction claims and the map did not list it for — the map record gains the id. **13 merged records** named a contributing source the target did not carry: four named the same path under the wrong donor and nine named a sibling whose text the target does not carry; the records now name the file the target carries.
* **Update**: **The declared pairs are complete and declared** (`scripts/audit.ts pairs` → 22 pairs, all mutual, `findings: 0`). The context-degradation pair is declared in both directions, the checkpoint pair and the approval pair carry their theme tags, and the seven pairs that shared only a topic tag now carry a dedicated theme tag of their own (`acceptance-criteria-timing-policy`, `control-failure-posture-policy`, `empty-result-posture-policy`, `finding-shape-policy`, `revision-round-continuity-policy`, `delegation-requirement-policy`, `working-copy-authority-policy`). The pair `chain-the-review-and-the-fix-in-an-unattended-run` ↔ `review-only-when-a-review-was-asked-for` was removed: the second instruction names the first as the declared exception to it, so the declaration reported a conflict that does not exist.
* **Update**: **The D12 decision record's table is regenerated from the corpus** (`docs/decisions/D12-declared-conflicts.md` §4) — it listed 13 of the 22 declared pairs, and its caption claimed the table was regenerated when nothing regenerated it. The table now lists every declared pair with its theme tag first, the caption states where the group marker of a policy pair is its theme, and `audit.ts pair-agreement` (22 declared, 22 listed, `findings: 0`) is the comparison that keeps it true.
* **Update**: **The fidelity measurement no longer scans every donor file for every corpus line** (`scripts/audit-report.ts`) — the donor corpus is 2790 files and 3 million tokens, and the previous measurement compared every one of the 12 929 body lines against every file: **45 s → 3.3 s** for the same measurement (11 018 of 12 929 lines token-faithful, 1911 divergent). The donor text is now indexed by the positions of its tokens, and a line is verified at the position of its rarest token. The index holds **only the content of the declared donors** — the 441 Markdown files that sit under a clone directory but outside the donor the manifest names (`cursor-plugins/advisor` and the other plugins of the `pstack` clone) are not part of the corpus and are no longer matched against it.
* **Update**: **The corpus validator no longer repeats the same work for every instruction** (`scripts/check-corpus.ts`) — the corpus grew from 102 to 2511 instructions and the check had grown with it: the instruction schema was parsed once per instruction (2511 times), every instruction file was read twice (once for the digest, once for the frontmatter), the eight donor directories were stat-ed once per provenance entry (3792 times) and every donor file was stat-ed once per instruction that cites it (3792 times for 1175 distinct files). Each of those is now done once per run: **the check fell from 3.7 s to 1.9 s** (the CLI from 3.5 s to 2.2 s), which is what brought the clone-dependent corpus tests back inside the per-test timeout of the package. The reported defects are unchanged: a donor that is missing or broken is still inspected per entry, so every entry that names it reports the same defect as before.
* **Update**: **The fidelity measurement is 14× faster and is no longer quoted as a fidelity rate** (`scripts/audit-report.ts`). The donor text is now indexed by the positions of its tokens instead of being scanned file by file for every corpus line: **45 s → 3.3 s** for the same measurement (11 014 of 12 929 body lines whose token run is found in a declared donor file). The honest description of that number is "lines whose token run is not found in a declared donor file", not "unfaithful lines": the check counts a permitted neutralisation as divergence, cannot see a deletion, and passes a line that adds a clause to donor text. An independent review of 40 sampled lines (seed 20261021) put 65 % of the first divergent lines in D11's permitted edits, 30 % in paraphrase and 5 % in two broken sentences — the rate is the corpus's own house style, and two broken sentences are a defect of execution rather than of style.
* **Update**: **Independent validation of the corpus and the repair of its findings.** The donors `addy-skills` and `bmad-method` were the only work that had been checked by their own author; an independent review by another model (deepseek 4.1, read-only, 170 instructions sampled sentence by sentence against the pinned donors) returned **0 blocker, 6 major, 16 minor** — and the defects were concentrated in what the decisions govern, not in the donor text.
  * **D13 was applied per instruction instead of per vocabulary** (5 findings): three instructions still carried a non-canonical severity label (`label-and-order-findings-by-leverage`, `check-the-five-quality-axes`, `label-code-review-findings`), one named a level its own body no longer defines (`rate-security-findings-by-exploitability`), one kept the donor's domain scale (`triage-audit-findings-by-reachability`), and two had a **risk or effort scale rewritten into the severity scale** (`state-the-risk-on-every-ticket`, `evaluate-every-path-forward-before-recommending-one`). The decision scopes the canonical scale to findings; the risk and effort scales are restored to the donor's `low / medium / high` and `High/Medium/Low`.
  * **D12's one-theme invariant was neither met nor checked** (4 findings): two pairs shared two tags, three pairs shared only a topic tag, two exclusions were declared one way only, and the decision record listed 3 pairs where the corpus declares 13. Every pair now carries **one dedicated theme tag** (9 new theme tags), the two one-way exclusions are mutual, the table of the decision record is regenerated from the corpus, and the four pairs whose only shared tag was a topic (`instruction-authoring`, `code-review`) got their own theme.
  * **D11 local fixes** (6 findings): an invented sentence, a lost verb, a sentence shredded into bullets, an added requirement, a cut reason, and a dangling reference after a neutralisation.
  * **Duplication inside one instruction** (3 findings): the severity rule stated three times with two definitions of *Minor*, merge residue in a grouped instruction, and two documents in one instruction.
  * **The processing map** (1 finding): the merged records named only their own file and fourteen of them named several targets. Every merged record now lists **every contributing file** in the `donor:path` form and names **one** target; the records that named several are reclassified as `split`.
  * The vocabulary was corrected with it: `test-placement-strategy` now names both alternatives, `instruction-authoring` is described as the topic it is, and `expand-contract` and `incremental-cutover` state the real difference (the shape of the change against the number of consumers). The dictionary holds **72 capability + 136 pattern**.
* **Update**: Step D, donor **open-knowledge-format** (89 files) — the corpus 2463 → **2512 instructions**: 49 new, 6 existing extended, 89 map records (5 `split`, 84 `rejected`). The donor is a **document format**, not a methodology: its 78 example bundles, 3 samples, licence, code of conduct and contribution guide are rejections with a specific reason each; the norms are the rules of the format itself — the frontmatter a concept document carries, provenance and trust and lifecycle, the staleness instant, the path and cross-link conventions, the index and the log, the attested computation and its verification, the versioned change, and the rules an agent follows when it writes or ingests such a bundle. Seven new tags (1 capability, 6 pattern) — created by the agent under the new rule that the vocabulary grows where the work needs a word it does not have; the dictionary holds **78 capability + 148 pattern**.
* **Update**: Step D, donor **gsd-core** (1815 files) — the corpus 1283 → **2463 instructions**: 1179 new, 176 existing extended, 1815 map records (every `.md` file of the pinned clone: 391 `split`, 179 `converted`, 61 `merged`, 1184 `rejected`). The donor was processed in **seventeen batches**; a **fidelity measurement** (every sentence of every body compared with the donor text) held at **0–4.6 %** rewritten fragments per batch. The duplicates the assembly found across batches were merged — five instruction pairs stated the same norm, five pairs shared a sentence that now lives in one of them, and forty-three batches that extended the same corpus instruction were merged into one updated spec so that no contribution is lost. The donor's plumbing (`uv run`, `{project-root}`, `gsd_run`, the phase folders, its completion markers) was rejected as host machinery; the norms inside it were mined.
* **Update**: The **tag vocabulary is no longer put to the owner** (owner decision, 2026-10-21): the mapping pass against the existing vocabulary runs first, and a tag that is genuinely needed and genuinely unique is created by the agent. The design §6 states the rule. The donor `gsd-core` added 11 tags (5 capability + 6 pattern) after 35 of its 46 proposals were folded into existing tags; the dictionary holds **77 capability + 142 pattern**.
* **Update**: **A second independent review, on the repaired instructions** (Devin, SWE-1.6 Slow, read-only, 14 files) returned 19 major and 2 minor findings. Checked against the pinned donors, the substantive ones held: a line invented in the risk instruction, a donor line truncated and then re-stated with an added word in the grouping instruction, a severity rule stated twice in one instruction. They are corrected. The findings that treated the **canonical severity scale** (D13) as a paraphrase of the donor were rejected: the decision requires the label to be rewritten, the criteria and the action of the level stay verbatim, and the summary of each affected instruction now says that the labels are the corpus scale mapped from the donor's own. The findings that missed a second provenance file (the MANDATORY block of a rendered skill, the follow-up question of the setup, the `detail` field of the grouping rule) were also rejected — the text is in the file the provenance names.
* **Creation**: Decision **D12** ([D12-declared-conflicts.md](decisions/D12-declared-conflicts.md)) — **opposing instructions are declared, not narrowed away**: a pair of instructions that state opposite rules names each other in `compatibility_excludes`, carries **one shared theme pattern tag**, and is reported by the catalogue with both names instead of being applied silently; where the user chooses, the two sides are the alternatives of one profile group (D10). The step D criteria were corrected: narrowing applies to the **same** norm stated twice. Thirteen pairs are declared in the corpus and the table of the decision record is regenerated from the instructions. SR-14, design §5a and §7 rule 5 were synchronized.
* **Creation**: Decision **D13** ([D13-canonical-severity-scale.md](decisions/D13-canonical-severity-scale.md)) — **one canonical severity scale**: Critical / Important / Minor across the corpus. The domain scales of the donors (four- and five-label) and the earlier groups of `format-quality-findings` (Must fix / Should fix / Nice to have) were rewritten to it; the criteria and the action of the level are kept verbatim, only the label changes. The decision scopes the scale to **findings**: a risk scale, an effort scale or a domain scale of the donor keeps the donor's own labels.
  * **D13 was applied per instruction instead of per vocabulary** (5 findings): three instructions still carried a non-canonical severity label (`label-and-order-findings-by-leverage`, `check-the-five-quality-axes`, `label-code-review-findings`), one named a level its own body no longer defines (`rate-security-findings-by-exploitability`), one kept the donor's domain scale (`triage-audit-findings-by-reachability`), and two had a **risk or effort scale rewritten into the severity scale** (`state-the-risk-on-every-ticket`, `evaluate-every-path-forward-before-recommending-one`). The decision scopes the canonical scale to findings; the risk and effort scales are restored to the donor's `low / medium / high` and `High/Medium/Low`.
  * **D12's one-theme invariant was neither met nor checked** (4 findings): two pairs shared two tags, three pairs shared only a topic tag, two exclusions were declared one way only, and the decision record listed 3 pairs where the corpus declares 13. Every pair now carries **one dedicated theme tag** (9 new theme tags), the two one-way exclusions are mutual, the table of the decision record is regenerated from the corpus, and the four pairs whose only shared tag was a topic (`instruction-authoring`, `code-review`) got their own theme.
  * **D11 local fixes** (6 findings): an invented sentence, a lost verb, a sentence shredded into bullets, an added requirement, a cut reason, and a dangling reference after a neutralisation.
  * **Duplication inside one instruction** (3 findings): the severity rule stated three times with two definitions of *Minor*, merge residue in a grouped instruction, and two documents in one instruction.
  * **The processing map** (1 finding): the merged records named only their own file and fourteen of them named several targets. Every merged record now lists **every contributing file** in the `donor:path` form and names **one** target; the records that named several are reclassified as `split`.
  * The vocabulary was corrected with it: `test-placement-strategy` now names both alternatives, `instruction-authoring` is described as the topic it is, and `expand-contract` and `incremental-cutover` state the real difference (the shape of the change against the number of consumers). The dictionary holds **72 capability + 136 pattern**.
* **Update**: Step D, donor **bmad-method** (327 files) — the corpus 592 → **1283 instructions**: 691 new, 123 existing extended, 327 map records (every `.md` file of the pinned clone: 205 `split`, 48 `converted`, 31 `merged`, 43 `rejected`), 394 rejection entries. The donor was processed in **nineteen batches**; a **fidelity measurement** (every sentence of every body compared with the donor text) held at **0–4.6 %** rewritten fragments per batch — the remainder are deliberate neutralisations of donor names and paths, the D13 severity rewrites and the D12 declarations. The duplicates that the assembly found across batches were merged: three instruction pairs stated the same norm, nine pairs shared one sentence that now lives in one of them, and twenty batches that extended the same corpus instruction were merged into one updated spec so that no contribution is lost. The donor's plumbing (`uv run`, `{project-root}`, `_bmad/`, `customize.toml`, the memlog) was rejected as host machinery, while the norms inside it (elicitation not direction, extract don't ingest, the append-only run log, the plan readiness gate) were mined.
* **Update**: Owner decisions applied to the donor `bmad-method` (2026-10-20). (1) **The tag vocabulary was mapped onto the existing one** before the package proposal: 133 proposed tags were reduced to **49** (11 capability + 38 pattern) — 84 found an existing counterpart and were not added (`author-a-requirements-document` → `plan-implementation`, `review-a-design-contract` → `review-code`, `generate-end-to-end-tests` → `write-tests-first`, `verification-gap-analysis` → `verification-before-completion`, `retrospective-analysis` → `code-audit`, `editorial-review` → `technical-writing`). The dictionary now holds **72 capability + 127 pattern**. (2) **The length budgets of a description are two different things** — the corpus's 500 characters stay the soft goal for the description, the donor's 1024 characters are the ceiling the validator enforces, and the donor's 800/1200 tokens are the budget of the whole entry. (3) **The three schemes for routing a review finding stay**, separated by their conditions: by the origin of the finding, by the action, and by the kind of review. (4) **The two vocabularies of evidence stay**, separated: the grade of a claim (`Direct / Supported / Inferred / Speculative / Unknown`) and the verdict of a checked claim (`verified / disputed / unverified / overturned`), with the confidence of a source as a third, separate measure.
* **Update**: The **tag vocabulary was audited** before the donor `bmad-method` (owner instruction): the whole dictionary — 62 capability + 91 pattern — was read against itself. Four duplicate pairs were found and merged, three orphaned tags were bound to the instructions they describe, and one pair of instructions stating the same norm was merged into one. The dictionary now holds **61 capability + 88 pattern** and **no tag is unused**.
  * merged: `improve-web-performance` + `improve-runtime-performance` → `improve-performance` (24 instructions — the two sets were the same theme: query plans, indexes, connection pools, caches, payload and rendering); `telemetry-by-question` → `operational-telemetry`; `documentation-extraction` → `untrusted-content-handling`; `test-cost-model` → `test-placement-strategy`.
  * the orphaned tags were bound: `approval-policy-proceed` → `proceed-without-waiting-for-confirmation` and `approval-policy-gate` → `size-and-gate-the-work` (D10: every alternative of a group carries its own pattern tag), `progressive-disclosure` → `structure-and-compress-guidance`.
  * the merged instruction: `place-tests-by-level-and-cost` + `choose-the-test-level` → `choose-the-test-level` (one norm — where a test is placed — with both sources); the corpus 593 → **592 instructions**.
* **Creation**: Decision **D12** ([D12-declared-conflicts.md](decisions/D12-declared-conflicts.md)) — **opposing instructions are declared, not narrowed away**: a pair of instructions that state opposite rules names each other in `compatibility_excludes`, carries **one shared theme pattern tag**, and is reported by the catalogue with both names instead of being applied silently; where the user makes the choice, the two sides are the alternatives of one profile group (D10). The step D criteria were corrected: narrowing applies to the **same** norm stated twice. Three pairs are declared in the corpus: `adapt-the-old-interface-to-the-new-implementation` ↔ `migrate-callers-and-delete-legacy` (`migration-strategy`), `run-each-check-only-when-the-code-changed` ↔ `verify-before-completion` (`verification-rerun-policy`), `choose-the-test-level` ↔ `choose-the-highest-test-seam` (`test-placement-strategy`). SR-14, design §5a and §7 rule 5 were synchronized.
* **Creation**: Decision **D13** ([D13-canonical-severity-scale.md](decisions/D13-canonical-severity-scale.md)) — **one canonical severity scale**: Critical / Important / Minor across the corpus. The domain scales of the donors (four- and five-label) and the earlier groups of `format-quality-findings` (Must fix / Should fix / Nice to have) were rewritten to it; the criteria and the action of every level are kept verbatim, only the label changes.
* **Update**: Step D, donor **addy-skills** (113 files) — the corpus 220 → **593 instructions**: 373 new, 24 existing updated, 113 map records (every `.md` file of the pinned clone: 49 `split`, 2 `merged`, 3 `converted`, 59 `rejected` with a specific reason), 224 rejection entries. The donor was processed in nine batches by nine executors; a **fidelity measurement** (every sentence of every body of at least 40 characters compared with the donor text) brought the corpus from a first pass of 18.7 % rewritten fragments down to **3.1 %** — the remainder are deliberate neutralisations of donor names, paths and tool names, each recorded.
* **Update**: Owner decisions applied to the donor `addy-skills` (2026-10-20). (1) **The tag vocabulary was mapped onto the existing one**: 134 proposed tags were reduced to **71** (24 capability + 47 pattern) — 63 found an existing counterpart and were not added (for example `design-public-interfaces` → `design-structure`, `interface-contract-design` → `structural-design`, `enforce-quality-gates` → `automate-rule-enforcement`, `quality-gate-automation` → `automated-enforcement`, `context-budgeting` → `bounded-artifact-reading`, `definition-of-done` → `completion-criteria`, `one-concern-per-change` → `code-minimization`); the dictionary now holds **62 capability + 91 pattern**. (2) **The severity scale is canonical: Critical / Important / Minor** — the donor's four-label and five-label domain scales and the existing `format-quality-findings` groups (Must fix / Should fix / Nice to have) were rewritten to the canonical three labels, the criteria of every level kept verbatim. (3) **Opposing instructions are declared, not silently narrowed**: three pairs carry a mutual `compatibility_excludes` and one shared theme pattern tag — `adapt-the-old-interface-to-the-new-implementation` ↔ `migrate-callers-and-delete-legacy` (`migration-strategy`), `run-each-check-only-when-the-code-changed` ↔ `verify-before-completion` (`verification-rerun-policy`), `choose-the-test-level` ↔ `choose-the-highest-test-seam` (`test-placement-strategy`); the catalogue reports such a pair as a conflict (SR-14) instead of applying both.
* **Update**: Step D, donor **matt-skills** (132 files) — the corpus 160 → **220 instructions**: 60 new, 9 existing updated, 5 source files merged into existing instructions, 81 rejections. New tag vocabulary (owner approved in one pass): 4 capability (`research-primary-sources`, `model-domain-language`, `teach-with-workspace`, `author-setup-scripts`) + 8 pattern (`domain-language`, `teaching-workspace`, `setup-scripting`, `progressive-disclosure`, `completion-criteria`, `expand-contract`, `vertical-slicing`, `explore-then-exploit`) — the dictionary now holds 38 capability + 44 pattern. The corpus validator caught four wrong donor paths in the draft and the repair was applied before materialisation.
* **Update**: Decision **D11** ([D11-product-language.md](decisions/D11-product-language.md)) — the product language: all documentation is maintained in **English**; corpus instructions are **not translated** but taken from the **original donor texts** (only cutting, merging duplicated sentences, neutralising donor names and paths, moving the trigger into `conditions_*`, and adding a completion criterion the donor itself states are allowed); tags, schemas, error codes and tool texts are in English. The whole corpus was re-authored from the donor originals in all three donors (superpowers, ponytail, pstack) and regenerated by the converter; the documentation bundle (29 documents) was translated into English; the tree now contains **0 Cyrillic characters**.
* **Update**: Step E, tasks E1+E2 — the source methodology profile (`config/vpmethodologyprofile.v1.schema.json` + `config/methodology-profile.json`: the SR-25 groups, the alternatives with their own pattern tags, `user_decision`, and the declared `default` of a product-policy group), the effective profile extension (`flow_level`, `verification` with the model inventory, the lane assignment and the lane policy) and the compose rule 4(g): a dependency on an inactive alternative is satisfied by the **active** alternative of that group; the mutual requirement between the two approval alternatives was removed from the corpus.
* **Update**: Step E, task E3 — the `vp-setup` skill: `skills/vp-setup/SKILL.md`, `skills/vp-setup/scripts/setup.ts` and `skills/vp-setup/scripts/cli.ts` — the carrier is detected (standalone / runtime / host shim), the model inventory is read from a JSON contract, the policy groups are resolved (a user decision that was not made stays **unresolved** and is reported, never defaulted), the verification lane follows the ladder of the corpus instruction, and the profile is written into a managed block (markers + fenced JSON) idempotently while foreign content is preserved.
* **Update**: Step E — the plan was approved (`task-plan-step-e.md`, rev 3; removed 2026-10-30) along with decision **D10** ([D10-policy-choices-and-model-inventory.md](decisions/D10-policy-choices-and-model-inventory.md)): opposing approval policies live in the corpus as **alternatives of one group** (each alternative has its own pattern tag; the shared one is a group marker), the choice is made by the **user in setup**, an unresolved group = a negotiation request; the ladder of executors (another family of another vendor → another model of the same vendor → a blind agent on the same model) + a model inventory in setup; the managed block in the YAML carrier carries a **JSON payload** (without a YAML parser, idempotency — by the parsed profile); setup hooks deferred to the runtime track. SR-25 (the group `approval-policy`, separate pattern tags of the alternatives, `VPEffectiveProfile/v1`) and design §7 (binding of an alternative + rule 4g: a dependency on an inactive alternative is satisfied by the active one) were synchronized.
* **Update**: Step D, donor **pstack** (Cursor plugin, 134 files) — corpus 102 → **161 instructions**: 59 new (data structure and module boundaries, inexpressible states, measurement of metrics, technical text, explanation of a subsystem, verification harness, classification of reports, a program of delegated work, decision trail), 10 existing updated, 10 merge files, 7 rejections. Tag vocabulary: 34 capability + 34 pattern. **Two architectural mandates of the owner** were implemented: (1) the pair of opposing approval policies (`proceed-without-waiting-for-confirmation` ↔ `size-and-gate-the-work`) now describes the algorithm, the condition and the alternative **in both instructions** and has a shared pattern tag `approval-policy` — the choice is made by the user's setup; (2) `verify-with-independent-lanes` contains the ladder of executors (another model family of another vendor → another model of the same vendor → a blind agent on the same model) with a weakness marker and without stopping the work; `record-available-executor-models` was added — setup records the available models and vendors.
* **Update**: Step D — the corpus was extended from 12 to **102 instructions**. Owner decision (2026-10-20): maximum coverage (an instruction covers both actions and **behavior**); one skill/file of a donor is cut into several **atomic** instructions; templates and prompts are broken down into rules (with an improved wording), the repository rules of the donor are rejected entirely; agent diagnostics — methodology; duplicates are first reduced **by narrowing** to non-overlapping instructions, the irreducible ones — an owner decision one by one. Processed **superpowers** (120 files → 73 instructions; 8 conflicts removed by narrowing; 72 rejections) and **ponytail** (60 files → 13 instructions; 12 merges into existing instructions; 36 rejections). Tag vocabulary: 24 capability + 23 pattern (the packages were approved by the owner one per donor). The processing map `corpus-map.json` records **every** carrier file with its result (`converted` / `split` / `merged` / `rejected` + reason); `check-corpus.ts` now checks the completeness of coverage (SR-66) and no longer reports a false "clean".
* **Update**: Step D — the converter as the single writer was extended: map entries for rejections, merges and splits (`--map-record`), the removal operation for a replaced instruction (`--remove`), acceptance of the status `split`; conversion is idempotent, tags are canonicalized through `tag_aliases`, the manifest vocabulary is owner content and is not changed by the converter.
* **Update**: Step C, Task 6 — the converter as the single writer of the manifest: `packages/powers/scripts/convert.ts` (`parseInstructionSpec`, `renderInstruction`, `convert`, `convertMany`, CLI) + `tests/convert.test.ts`. Canonical rendering of `.md` (key order of §5, block lists, `key: []`, `provenance` as lines), `sha256` of the raw bytes, idempotency (a repeated conversion changes no file and raises no revision), merging of ids for one donor file (`status: split`), tags reduced to canonical ones through `tag_aliases`, the manifest vocabulary — owner content (the converter does not change it), all schemas from the root of the package. Three review rounds: rounds 1–2 → CHANGES-REQUIRED (1 blocker, 6 major, 6 minor) — all findings closed; round 3 → all previous ones closed, 1 blocking remained (an alias tag was not canonicalized) → closed.
* **Update**: Step C, Task 5 — the seed corpus and the corpus validator: 12 instructions in `packages/powers/instructions/` (norms in Ukrainian, 21 lines, sources — superpowers 11 + ponytail 1 by the pinned revisions from `donors.yaml`), `packages/powers/catalog.json` (identity + the approved vocabulary of 12 capability + 11 pattern + the alias `tdd` + 12 entries with `sha256`), `packages/powers/corpus-map.json` (12 `converted` entries), `packages/powers/scripts/check-corpus.ts` + `tests/check-corpus.test.ts` — the validator **only reads** and checks: manifest ↔ disk ↔ digest, identity by file name, schemas, the vocabulary and exceptions, the alias direction, the artifact contract, provenance ↔ `donors.yaml` ↔ clone, compatibility, map ↔ corpus, the status rules of the map. Two review rounds: round 1 → CHANGES-REQUIRED (6 major, 3 minor) — all findings closed; round 2 — verification of the fixes.
* **Update**: Owner decision (2026-10-20): the tag vocabulary is approved **in a batch at the completion of processing each donor or phase** (design §6) — the seed package (12 capability, 11 pattern, 1 alias) was approved in a single pass. Design §6 was updated (the vocabulary process, manifest bootstrap as owner content) and so was the step C plan.
* **Update**: Step C, Task 4 — the deterministic `decision.evaluate` operation and the catalog CLI: `decisionEvaluate` in `skills/vp-mode/scripts/catalog.ts` (input: operation/product/context/tags/candidates; output: selected/score/rationale/provider/fallback/fallbackReason; refusal reasons: `no-candidates`, `unknown-candidate`, `candidate-not-allowed`, `invalid-format`; on any bad input — a fallback to the main agent, SR-18/SR-20; score — the number of matched requested tags and an explicitly **not calibrated** scale, SR-21) + `skills/vp-mode/scripts/catalog-cli.ts` (the commands `tags|search|get|compose|evaluate`, JSON on stdout, JSON `{code,message,details}` on stderr + exit 1, the catalog is located relative to its own file, the profile is validated against `vpeffectiveprofile.v1`) + `tests/catalog-cli.test.ts`. Two independent review rounds: round 1 → CHANGES-REQUIRED (4 major, 5 minor) — all findings closed; round 2 → ACCEPT.
* **Update**: Step C, Task 3 — the catalog model and the `catalog.*` operations: `skills/vp-mode/scripts/catalog.ts` (`loadCatalog`, `loadInstructions(catalog, directory)`, `catalogTags`, `catalogSearch`, `catalogGet`, `catalogCompose`, `CatalogError` with codes) + `tests/catalog.test.ts` and the fixtures `tests/fixtures/catalog/`. Key rules: the `sha256` of the raw bytes of an instruction is compared with the manifest (a mismatch → `CATALOG_DIGEST_MISMATCH`); a tag outside the vocabulary → `CATALOG_TAG_UNKNOWN` (taking `tag_exemptions` into account); search returns **only metadata** (AC-05) with the dimensions capability/pattern/ids/roles/products/conditions (SR-10, SR-70) and alias→canonical reduction; compose proceeds in the order required → matches → profile filter → closure of dependencies → `excludes` check (SR-13: a dependency does not disappear silently) and returns the execution context (SR-23). A normative gap was closed: AC-36 required filters by role and product, but the instruction format had no such fields — the optional `roles[]`/`products[]` were added (the `vpinstruction.v1` schema, design §5, SR-06); the search conditions were implemented as a deterministic token match (Unicode word boundaries) within the existing `conditions_*`. Three independent review rounds: rounds 1–2 → CHANGES-REQUIRED (1 blocker, 3 major, 8 minor) — all findings closed; round 3 → ACCEPT.
* **Update**: Step C, Task 2 — the frontmatter parser: `skills/vp-mode/scripts/frontmatter.ts` (`parseFrontmatter`, `Frontmatter`, `FrontmatterError` with the field `line`) + `tests/frontmatter.test.ts`. The boundary of the YAML subset is fixed in design §5: flat scalars and block lists; **an empty list — only `key: []`** (the only permitted flow literal, needed for guidance instructions with an empty `required_data`); values with `:` — only in double quotes; `=`, `;`, `#` — literals; not supported (an explicit error rather than silent interpretation): nested maps, multiline blocks, anchors/aliases, YAML tags, a list within a list, a duplicate key. An integration test "parse → `validateAgainstSchema`" on the **verbatim** example of §5 and on a guidance fixture. Three independent review rounds: rounds 1–2 → CHANGES-REQUIRED (1 blocker, 3 major, 5 minor/low) — all findings closed; round 3 → ACCEPT.
* **Update**: Step C, Task 1 — the VP schemas and the mini-validator. Created `config/vpcatalog.v1.schema.json`, `config/vpinstruction.v1.schema.json`, `config/vpeffectiveprofile.v1.schema.json` and `skills/vp-mode/scripts/schema.ts`: a validator of a limited JSON Schema subset **without dependencies** (`type`, `required`, `properties`, `additionalProperties` as `false` or a schema, `enum`, `const`, `pattern`, length/number bounds, `items`, `$ref` → `#/definitions/*`, `allOf`, `if`/`then`, `not`; the annotations `title`/`description` are ignored) + `tests/schema.test.ts` (32 tests, 100 % lines/functions). The instruction schema describes the **frontmatter form** (design §5): flat keys, `provenance` — a list of lines `donor=…; license=…; revision=…; path=…` with `minItems: 1`; there is no `content` in the frontmatter. The rules the schema does not express (links to `donors.yaml`, uniqueness, the vocabulary, the alias direction, `verified_by` for non-guidance instructions, `split` ⇒ ≥2 `instruction_ids`) were moved into the mandatory rules of `check-corpus.ts` in the step C plan. A guard test: each `config/*.schema.json` (including `vpcorpusmap.v1`) passes `validateSchemaDefinition` without errors. Four independent review rounds (DeepSeek): rounds 1–3 → CHANGES-REQUIRED (2 blocker, 6 major, 9 minor/low) — all findings closed; round 4 → ACCEPT.
* **Update**: The VP coverage gate was made real: in `packages/powers/bunfig.toml` the `coverage = false` setting was removed, because of which `bun test --coverage` printed no report and checked no threshold; now `test:coverage` shows 100 % lines/functions and reports unease. An entry pattern `skills/*/scripts/*.ts` was added to `packages/agent/knip.config.ts` (the same owner exception D9 rev 2; without it knip does not see `skills/` and gives a config hint) — the catalog design §4 and `AGENTS.md` §5/§8 were synchronized (VP schemas: `VPCatalog/v1`, `VPInstruction/v1`, `VPEffectiveProfile/v1`, `VPCorpusMap/v1`; the source `VPMethodologyProfile/v1` (D8) and the resolved `VPEffectiveProfile/v1` are distinguished). In the step C plan the boundary of the schema subset and the list of mandatory rules of the corpus validator were clarified; in the design the truncated list of `catalog.json` was fixed along with the contradiction in the direction of `tag_aliases` ("alias → canonical").
* **Update**: Restored the destroyed queue rows in `next-actions.md` (a legacy of a non-idempotent patch): the table "Order and gates" had rows only for A0/A/B, while steps **C** and **D** existed as fragments — now they are restored in full, a "Status" column was added (A0/A/B — closed, C — in progress, D/E/F/G — not started), and the duplicated `corpus-map.json` row in the files table was removed. A broken cell in the validation rules table of the design (§5) and the escaping of `|` in table D-01 of the implementation plan were also fixed.
## 2026-10-19
* **Creation**: `task-plan-step-c.md` (removed 2026-10-30) — six tasks: (1) VP schemas + a dependency-free mini-validator of a JSON Schema subset; (2) a frontmatter parser with a limited YAML subset; (3) the catalog model + `catalog.tags/search/get/compose` + the manifest ↔ disk link through `sha256`; (4) a deterministic `decision.evaluate` + CLI; (5) a seed corpus of 8–12 instructions, `catalog.json`, `corpus-map.json`, the corpus validator; (6) `convert.ts` as the single writer. Each task — a test before the change, implementation, verification, a separate commit.
* **Update**: Round 4 validation (DeepSeek V4.1 Flash) — 4 blocker, 12 major, 5 minor; closed: duplicates of the §13 / AC-32…AC-41 / AC-30b blocks (non-idempotent patches), leftovers of `tooling/` and `corpus/` in the execution documents, extension of CAT-D3 to SR-15/D3/§9/plan/next-actions, the `instruction_ids` requirement for split/merged in the map schema, the owner role in D2, the validator path in D9, the list of SRs without AC in traceability, the single name of the profile schema, the manifest test (AC-42) in the design, ID uniqueness in `check-okf.ts`.
* **Update**: Owner decision: (1) the role "Vida Powers owner" is performed by the repository owner, the unit of registration is the role, not the person (BR-Q3, D2 rev 3); (2) CAT-D3 closed — `catalog.json` is the single listing of the corpus with the `sha256` of each instruction, generated by `convert.ts` as the single writer (SR-76, AC-42).
* **Update**: Version rule: the content version — **only in metadata** (`revision` in the frontmatter), file names contain no versions, dates or statuses (the exception — schema names `*.v1.schema.json` per the repository convention). The version was removed from the H1 of the plan; `revision` was synchronized with the actual changes of round 3 (plan 3, BR 2, traceability 2, next-actions 2, research 3, D1 2, D4 2); the rule is fixed in `AGENTS.md` (invariant 13) and in the catalog design.
* **Update**: Round 3 validation (DeepSeek V4.1 Flash) — 4 blocker, 18 major, 11 minor; the whole package was applied: a single layout (`instructions/`, `scripts/`, `skills/*/scripts/`) in all execution documents, check commands (`bun run --cwd`, explicit .md lists), BR-21 and D9 brought in line with the actual state, D6 as a separate decision (the log = bundle log per OKF §9), the map contract `VPCorpusMap/v1` + SR-66, 9 new SRs (SR-66…SR-75) and 10 new ACs (AC-32…AC-41) for 9 coverage gaps of research, `decision.evaluate` v1 deterministic, the direction of aliases, the single names of provenance fields, the bootstrap budget (≤20 instructions, ≤64 KB), CRAP deferred as CAT-D6, regeneration of traceability + the CAT-D section.
* **Update**: Catalog design → rev 4 (per owner decisions): the **processing map** `packages/powers/corpus-map.json` (`VPCorpusMap/v1`) was added — donor + revision + file → `converted`/`split`/`merged`/`rejected`; rejections are recorded in the map, the inventory remains in `.tmp`; conversion is idempotent by the donor revision. The **tag vocabulary** (`catalog.json`) is approved **in a batch pass**: the agent collects proposals, the owner approves in a single pass; the vocabulary is also the terminology authority for merging. AC-31 and traceability were synchronized.
* **Update**: The owner decision on the formation of instructions was applied (catalog design → rev 3): `provenance` is now a **list of sources** (`donor=…; license=…; revision=…; path=…`); deduplication — **merging**: one norm = one instruction with all sources and the better terminology (terms per the controlled vocabulary), separate "discarded duplicates" no longer exist; the section "5a. Formation of instructions (step D)" was added with phases 1–6, the measured volume of candidates and the rule for filtering out the donor's infrastructure. SR-06, SR-07, AC-01, AC-30, traceability were synchronized.
* **Creation**: `catalog-design.md` (removed 2026-10-30) — the structure of the package (instructions as `.md` with metadata in a flat directory, `catalog.json` as identity + vocabulary + aliases + exceptions, tooling inside the skills, product support in `scripts/`), the instruction format with canonical field names, the contracts of the four operations, the effective profile for `compose`, corpus validation, tests and gates. The reviewing builder raised 10 questions; 8 were closed by the author, 2 — by an owner decision (the normativity of the D3 model change, the payload of the plugin).
* **Update**: Synchronization of the normative documents with the catalog design: D3 → rev 2 (the canonical catalog = `.md` instructions + `catalog.json`), SR-01/SR-06/SR-15/SR-34/SR-62 (field names and encoding, the format of the catalog and the instruction, an exception for the frontmatter), AC-01/AC-09 + a new AC-29, traceability (the D3 row, the design as a source), the bundle index.
* **Creation**: The canonical documents of the product (step B): [business requirements](business-requirements.md) (B-01…B-23, NFR-01…06), [system specification](system-specification.md) (SR-01…SR-65), [acceptance criteria](acceptance.md) (AC-01…AC-28 + the section "what we do not prove"), [traceability matrix](traceability.md) (research § → BR → SR → AC, decisions D1–D9 → SR/AC). All — with the status `draft`; `verified` will be set after the owner's approval.
* **Update**: Steps A0 and A closed. A0: the repository dependencies were installed (`bun install --frozen-lockfile --cwd packages/agent`, the tracked file `bun.lock` was not changed); the gate `lint:knip` returns `{"issues":[]}` and exit 0 — the workspace `packages/powers` is registered, `ignoreBinaries: ['check']` (the Bun subcommand `check` — not an npm binary), and the scratch directory `.tmp` is excluded by `.gitignore` itself (a separate `ignore` is not needed). A: `.bun-version` (1.4.3), `bunfig.toml`, `tsconfig.json` (with `erasableSyntaxOnly` for type-stripping), the scripts `test`/`typecheck` and the VP's own install directory (`packages/powers/bun.lock`, only `@types/bun` + `@types/node`) were created; it was verified that the same plain-TS file runs without a build both under `node` and under `bun`.
* **Update**: The infrastructure constraint of the plugin was recorded (owner decision): VP has no runtime, bundler, package manager, CLI framework or test runner of its own; the plugin code is runtime-agnostic (only `node:` modules, no external dependencies); **the scripts shipped in the skills** (setup, instruction search) — plain TS without a build (Bun/Node/Deno); machine formats — JSON, YAML only for human manifests. Updated: `AGENTS.md` (section 3 + invariant 12), `next-actions.md` (steps C, E) and `implementation-plan.md` (Global Constraints).
* **Update**: knip was configured for the VP plugin — in `packages/agent/knip.config.ts` the workspace `packages/powers` was added (entry: `tooling/*.ts` + tests, project: code files, ignore: `.tmp/**`), in `packages/powers/` a `package.json` was created (knip treats a workspace only as a directory with a `package.json`) and so was the first real test `tests/donors-manifest.test.ts` (13 checks, 13 pass). The exception for a change in `packages/agent` is recorded in D9 (rev 2).
* **Creation**: [Next actions within packages/powers](next-actions.md) — the queue plan A0 → A → B → C → D → E → F → G with gates, checks, a list of files and deferred dependencies.
* **Creation**: [Decision D9 — work scope](decisions/D9-scoped-to-powers.md) recorded: the current scope is limited to the `packages/powers` directory; registration in the shared root files of the repository and changes in `packages/agent` — deferred; runtime requests are issued as documents in `docs/requests/`.
* **Creation**: `packages/powers/AGENTS.md` — instructions for the agents developing the product: bootstrap, boundaries of work, tool chain, verified commands, directory structure, invariants, accepted decisions, known risks, definition of done, list of prohibitions.
* **Creation**: `packages/powers/README.md` — a detailed description of the product: architecture, the instruction and catalog model, selection and routing, methodology policy, skills and initialization, delivery channels, materialization and Work Items, structure, practical scenarios, roadmap, status, donor licenses.
* **Creation**: [Decision D8 — methodology profile](decisions/D8-methodology-profile.md) recorded: one schema `VPMethodologyProfile/v1` belongs to VP; the carrier depends on the environment — Runtime has a section in `.vida/project.yaml`, Standalone — a managed YAML block of the project instruction file, the host layer — the project config file.
* **Creation**: [Decision D7 — environment-driven initialization](decisions/D7-consumer-initialization.md) recorded: `vp-setup` determines the environment and writes the configuration into the matching carrier — the project instruction file, the config file of the agent runtime, or the template-based project config file.
* **Update**: [Decision D5](decisions/D5-decision-provider.md) refined to rev 2: routing is LLM selection, agent formation from a fixed reference (the instruction catalog) and the flow level (`Full`/`Medium`/`Light`); the owner of the execution graph remains untouched.
* **Update**: [Research document](research/vida-powers-product-research.md) §4.8 — Workflow Routing defined as LLM selection + agent formation + flow level; the mentions of the provider "Jeff"/"Jev" (§4.8, §8.4, §12) were replaced with a provider-neutral wording.
* **Creation**: [Decision D4b — marketplace owner and hosts](decisions/D4b-marketplace-and-hosts.md) recorded: `packages/powers` is itself the marketplace owner (per-host `marketplace.json` with `source: "./"`, publication as a Git repository through the existing Source mirror pattern); Codex — the verified first host, the other hosts — declared support with a marked limitation. Refines D4, does not revoke it.
* **Creation**: [Decision D4 — VP delivery channels](decisions/D4-delivery-channels.md) recorded: the scope includes three channels — a separate VP plugin, a build into the agent delivery package and a public marketplace channel; the skill surface — `vp-mode` (the main orchestration skill) and `vp-setup` (the auxiliary setup one).
* **Update**: [Research document](research/vida-powers-product-research.md) refined: the main working entry point is named `vp-mode` (the orchestration skill), `vp-setup` — the auxiliary setup skill. The content of the concept did not change.
* **Update**: `implementation-plan.md` (removed 2026-10-30) — Stage 5 renamed to "`vp-mode`, `vp-setup`, the package and the delivery channels", requirements for the three channels were added (per-host plugin manifests, a build with provenance, the marketplace definition); the marketplace moved from Stage 9 into scope.
* **Creation**: [Decision D3 — VP instruction catalog](decisions/D3-instruction-catalog-and-registry.md) recorded: VP is standalone — its own catalog `VPCatalog/v1` and its own `catalog.*` scripts, installation as a separate plugin with a launch skill and a hook; in the mode of building into the agent delivery package, the agent package must have its own extended instruction registry (a runtime work item, owner — agent maintainer). `research_decision.registry` is not changed.
* **Creation**: [Decision D2 — ownership and workspace model](decisions/D2-ownership-and-work-space.md) recorded: VP is implemented as a monorepo of products — each plugin has its own owner, its own documentation, its own task set and its own workspace; VP Work Items and evidence live in the product (`packages/powers/docs/work/`), coordination — in the repository (`.agent/`).
* **Creation**: [Decision D1 — product placement](decisions/D1-product-placement.md) recorded: Vida Powers lives in `packages/powers` as the third product of the repository; `packages/plugin` remains the Codex layer between the Codex host and the agent. A "Decisions" section was added to the bundle index.
* **Update**: `implementation-plan.md` (removed 2026-10-30) updated to rev 2.1 — the remarks of the independent review of round 2 were applied: decision D8 was added (where the methodology profile schema lives) along with a Runtime request in Stage 4, D-07 was clarified (the exact composition of `artifact_contracts`, the field `implementation_fingerprint`), the rigid `source_path` template of the registry and the Root integration of the projection were documented, the DAG was aligned with the dependency table, coverage gaps of research §12, §7.3, §9.3 and §5 were closed.
* **Update**: [Research document](research/vida-powers-product-research.md) moved to OKF v0.2 frontmatter — `type`, `sources` with trust signals (`author`, `last_modified`), `generated`, `verified`, `status`, `stale_after`; the research change log was moved from a separate file into this bundle log, as the document itself requires (§7.1).
* **Creation**: `implementation-plan.md` (removed 2026-10-30) created (rev 1) and rewritten (rev 2) after the independent review of round 1 — verdict REJECTED, 6 blocker, 12 major, 4 minor.
* **Creation**: [Research document](research/vida-powers-product-research.md) added to the bundle; the document itself was generated on 2026-10-17.
* **Creation**: The bundle index [index.md](index.md) created, the bundle declared as Open Knowledge Format v0.2 through `okf_version`.
* **2026-10-22 H0 source-quality repair (.84).** The historical publication assurance gate failed. Both staged and committed `git diff --check` runs exited 2. They reported extra blank EOF lines in `REQ-D3-D8-runtime-request.md`, `VP-5.md`, `VP-6.md`, and `VP-7.md`. We removed one terminal LF from each file and preserved all preceding bytes. The repaired patch and aggregate checks pass. Independent `.85` review remains pending. Source-quality closeout stays open.
* **Update, 2026-10-23:** The [REQ-D3-D8 request](requests/REQ-D3-D8-runtime-request.md) now binds the current published Source commit and exact VP catalog, profile, schema, catalog-reader, and setup inputs. It distinguishes the current Agent config, VP setup JSON bridge, and D8 `.vida/project.yaml` target. The packet is prepared for owner review, unsent and unaccepted. Step G remains open without attributable handoff or admission evidence.
* **Update, 2026-10-23 — F caller implementation (.104):** The owned candidate adds append/replay results and read-only deterministic candidate rows to the sole findings store owner; adds `findings append|candidates` to the existing catalog CLI with explicit absolute paths, catalog-independent dispatch, and redacted JSON errors; and documents query-before-append, semantic caller review, distinct observation IDs, explicit merge events, and the sequential single-host boundary. `.102` I-1..I-4 and M-1..M-4 are reflected in the rev 5 plan. Candidate evidence: process RED before code (`CATALOG_INVALID`, exit 1); focused Bun run 55 pass / 0 fail / 301 assertions; candidate `bun check --project tsconfig.json` no type errors in 29 files; isolated CLI query/append/query/replay smoke passed with one row and exact replay. This is implementation evidence under review, not acceptance: AC-20/21/23 remain open, AC-22 partial, AC-24 component-only; no real findings event or host/Runtime acceptance exists. Full package tests, coverage, canonical typecheck, Agent Knip, independent review, G rebind, and root reconciliation remain pending.
* **Update, 2026-10-23 — F caller review correction (.113):** The isolated candidate repairs all eight `.110` findings. It rejects duplicate observation IDs, returns full query identity, rolls back partial appends, and reports `FINDING_STORE_RECOVERY_REQUIRED` when rollback cannot be confirmed. Findings parser errors redact raw arguments; findings accepts only its two command-specific flags; event paths reject raw dot components. The F plan now refers to existing VP-5/6/7 records and places G rebind after the final F bytes but before handoff/admission. Bun 1.4.3 RED against unchanged `.104` production reports seven behavior failures in 61 tests; focused GREEN passes 61 with 367 assertions, the candidate typecheck passes 29 files, and receipt-only CLI smoke passes. This remains candidate evidence under review, not acceptance. AC-20/21/23 remain open, AC-22 partial, AC-24 component-only. No real finding event, host acceptance, Runtime acceptance, or F closure is claimed. Full package tests, coverage, root typecheck and Knip, independent review, G rebind, and root reconciliation remain pending.
* **Update, 2026-10-23 — F Source integration and SR-55 (.117):** Root accepted the `.116` code/evidence READY review for the exact nine-path aggregate. The aggregate is now integrated at the current Source; the four TS/test files retain the exact reviewed candidate bytes. The plan and VP-6 trace now include SR-55; `vp-mode/SKILL.md` states that a third-party fix proposal is an optional human loop after main work and still requires permission before action. The initial integration gates ran before the status-row update; final five-document OKF/Markdown and source-stability checks remain pending. See the current Step F row in [next actions](next-actions.md) for gate results. AC-20/21/23 remain open, AC-22 partial, AC-24 component-only; no real finding event, host acceptance, Runtime acceptance, or F closure is claimed. Step G remains open, unsent, and unaccepted.
* **Update, 2026-10-23 - H0 source-quality baseline status correction:** Step H revision 6 records Source-quality closeout CLOSED for the accepted baseline at commit fafb40158d20a2a10155d6ef984dfd55c36be23d, based on accepted .89 publication review (SHA-256 3d5cb04bc3299f45927248d32c9ca62c6996f05c42d399cd42b91a60f68072e6) and .91 WORK closeout receipt (SHA-256 4f217726c4de535a9480c1df1cb2d8e1c184d84c79444fb3867afc94837d37b9). Later G publication at HEAD e73f16f693f8a93cdfbdd8685eaa6c75310243be does not reopen that baseline. Historical .67 remains overall NOT_CLOSED and packagePass=false; H1 remains NOT_CLOSED with no donor/source admission. This correction does not establish package, product, release, host, legal, public-metadata or Runtime acceptance.
* **Update, 2026-10-28 — approach foundation:** Added the descriptive vocabulary, semantic parser corrections and v1.2 schema pairing, with focused tests and the target contract. Reader, corpus integration and clean cutover remain pending.
* **2026-11-07 — H2-SBVF P1 implementation and SWE-2 CHANGES fixes.** The independent SWE-2 review returned CHANGES on P1. The fix batch aligns `parseVariantScalar` with P2 (`encodeVariantScalar` emits the quoted frontmatter scalar; parsing accepts decoded JSON text from `parseFrontmatter`), enforces v2 tag/role/product/provenance formats and required conditional classification, rejects reserved `family-` variant IDs and decoded control/separator characters, and requires lowercase `source.rawSha256`. `artifact_contract_verified_by` remains type-only, including empty strings, to match v2. Regression coverage now includes the frontmatter integration, quoted-input rejection, scalar metadata formats and hashes, classification boundaries, direct/decoded controls and reserved IDs. Typecheck passes; package suite: 895 passed / 4 skipped / 0 failed; coverage: 100% functions and lines; corpus check: 3,746 instructions / 0 issues; OKF: 72 concepts / no failures or warnings. No corpus, catalog, corpus-map data, instructions or fidelity receipt changed. Independent re-review remains pending; no acceptance claim is made.
* **2026-11-08 — H2 module scale implementation.** Generalized single-module selection to map-primary donor/source groups with deterministic `cNN` IDs, then added chunked donor batch plan/apply/verify using the existing module writer and rollback contract. Review hardening binds each batch record entry to its module apply plan, receipt and internal review, checks the rolling and final catalog SHA, validates the batch review, and compares module compose to the atom-cohort dependency closure instead of requiring the cohort size to equal the composed count. Fixture-only tests cover selector bounds, deterministic batching, sequential apply, drift/review rejection, record binding, same-count catalog drift, dependency closure, one-module rollback and batch verification. Typecheck exited 0; tests: 976 passed / 5 skipped / 0 failed; coverage: 100% functions and lines; corpus: 3,737 instructions / 0 issues; vector: 12 batches, 3,737 instructions, 3,429 map records, 1,258 baseline files; OKF: 72 concepts / 0 failures / 0 warnings. No canary apply or real-corpus mutation was performed.
