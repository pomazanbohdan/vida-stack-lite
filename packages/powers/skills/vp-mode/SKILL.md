---
name: vp-mode
description: Find applicable Vida Powers instructions by intent and retrieve one profile-aware bundle.
---
# vp-mode

Read the sidecar and role bootstrap. Resolve `<skill-dir>` to this skill and
`<snapshot>` to the selected catalog. Keep the same catalog, effective profile
and applicable approach selectors throughout.
Always supply the effective profile for the `vp-mode` retrieval workflow.
If an explicit profile is missing or invalid,
stop dependent retrieval and never substitute a marker block. Read
`references/profile.md` for profile carriers, snapshot schema and policy owners.

Name the outcome, target, permitted actions, exclusions and required proof. Read
project-owned procedures directly. Use the catalog for reusable practice. A match
grants no write, merge or approval authority.

## Search and retrieve

1. For each distinct intent, start with 3–6 literal terms from task evidence.
   `bun <skill-dir>/scripts/catalog-cli.ts search --for "<terms>" --profile <effective-profile.json> --catalog <snapshot> --strict`
   For an exact tag, replace `--for` and `--strict` with `--capability` or
   `--pattern`. Keep distinct intents separate. Use form/domain filters only
   with task evidence.
2. **Fallback on the observable signal.** Check candidate descriptions against
   the intent, even when `resolved:` reports a match. Treat `weak match`,
   `ambiguous:` or an unrelated result as unresolved. `--strict` returns exit 3
   with no rows for weak or ambiguous results. If the printed suggestions contain
   a fitting tag, search it directly. Otherwise run `tags --query` with the same
   terms, then search the chosen tag. A default pattern is a frequency hint.
   The first page has 10 rows with `--for` and 20 with exact selectors. Use the
   printed `--offset` to continue the same search if needed.
3. Search rows are instruction IDs and summaries. Module matches appear as atom
   IDs, and capability and pattern tags are filters. Never reconstruct an ID from
   its title. Select the smallest set of distinct returned IDs that covers the
   intents, check applicability and exclusions, then fetch them together.
   `bun <skill-dir>/scripts/catalog-cli.ts get --id <id...> --profile <effective-profile.json> --catalog <snapshot>`
   `get` calls `catalog.compose` with every ID required and includes mandatory and
   transitive dependencies. Do not issue one get per ID or manually concatenate results.
   The `catalog.get` library operation remains a single-record inspection API and is not a bundle assembler.
4. Before applying the bundle, check the returned source and its `Applies when`,
   `Does not apply when`, `Output type` and `Verified by` obligations. Read `references/bundle.md` fully
   for measurement and materialization. The limit is at most 20 instructions and
   64,000 UTF-8 bytes. On overflow, return `CATALOG_BUNDLE_LIMIT_EXCEEDED`,
   reject the whole bundle and do not return partial results or trim mandatory and transitive dependencies.

When retrieval serves as evidence for someone else, run
`bun <skill-dir>/../../scripts/check-retrieval.ts --catalog <snapshot> --report <report.json>`
or use `--report -` with JSON on stdin. The receipt validates the intent/ID map.

```json
{"intents":[{"name":"<short intent>","terms":["<search terms>"],"ids":["<chosen ID>"],"rows":["<ID seen in a row>"],"capability":"<declared tag>"}]}
```

`name`, `terms` and `ids` are required. Supply the terms as an array. If `rows`
is supplied, the receipt rejects an ID absent from it. Record the actual fallback
tag in `capability` or `pattern` when used. Read `references/examples.md` for PRs
or translated terms. After a shell/path failure, fix the path once and never repeat the identical failing command.

## Profile and execution

The effective profile selects the active alternative. On `profile_refresh_required: true`,
refresh with `vp-setup` before interpreting `resolution_required: true` as a negotiation request.
Only a conflict with `resolution_required: true` and no `profile_refresh_required: true` is a user negotiation request.
For a needed unresolved policy group, name the group and alternatives in the
negotiation request. Never choose a default or compose either alternative.
Direct `catalog.compose` calls without `--profile` remain unfiltered diagnostics, where
conflicting canonical policy alternatives in the selection or dependency closure return `CATALOG_PROFILE_CONFLICT`.
Diagnostic output is not a resolved session bundle.

Apply role, task scope, methodology and `flow_level` through `references/bundle.md`.
Agent Fallback routes to the main agent on unavailable agent, timeout, API error,
malformed format, unknown candidate ID or insufficient confidence. Record selected IDs
and fallback reason. Follow the `artifact_contract` and materialize only outputs
and verification actually produced (SR-22, SR-23, SR-24, SR-25, AC-13, AC-14).
Read `references/findings.md` or `references/artifacts.md` for those operations.
