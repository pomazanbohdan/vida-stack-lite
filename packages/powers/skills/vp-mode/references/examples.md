# PR Routing Examples and Translation Rules

## PR routing examples

- **"Review TypeScript changes in this PR and report regressions; do not edit"**: the target is the diff, the permitted action is review, and the output is evidenced findings. Terms `pr review regression` come from that request. Map them with `tags --query pr review regression --catalog <snapshot>`; when the selected dictionary confirms `review-code` and `code-review`, use `search --capability review-code --pattern code-review --profile <effective-profile.json> --catalog <snapshot>` for candidates. The TypeScript changes support `engineering`, but omit `--domain engineering` when the selected corpus is unclassified: the filter would exclude those instructions. Inspect candidates for the actual review and regression intents. No fix, commit, or merge authority follows from a match.

- **"Review the deployment runbook PR"**: inspect the supplied runbook and requirements before choosing a direction. A PR containing operational guidance does not inherit `engineering` merely from its PR label; omit a domain until its content supports one.

- **"Process this PR"**: the requested result and permitted actions are unspecified. Inspect the supplied context first; if it leaves materially different review/fix/merge outcomes, use the existing clarification route before taking a dependent action. Discovery does not supply missing authority.

- **"Review the PR, then fix confirmed defects in the named files"**: preserve both intents and the explicit file boundary. Retrieve the authorized review and repair rules under the effective profile. If their declared exclusions conflict, resolve that conflict through the current owner; do not split bundles merely to evade it.

## Worked intent tables

### Code audit by facets

Goal: "Audit the order service for correctness and safety; do not edit." Derive facets from the target (modules, classes, risk surfaces), not only from the wording:

| Facet | Literal terms | Intended proof |
|---|---|---|
| input validation | `input validation boundary` | instruction whose `Applies when` covers untrusted input at the service boundary |
| shared state | `shared state mutation` | instruction covering state updates and their ordering |
| cache | `cache expiry eviction` | instruction covering invalidation/staleness of cached results |
| concurrency | `thread safety shared access` | instruction covering safe concurrent access (a `chaos-safety` hit does not evidence this facet) |
| failure handling | `failure recovery rollback` | instruction covering failure modes and rollback |

Search each facet separately (`search --for "<terms>" --profile <effective-profile.json> --catalog <snapshot> --strict`), apply the saturation stop from `SKILL.md` step 3 per facet, then fetch all chosen IDs in one `get`. A facet with no selectable atom after the stop rule is reported as a coverage gap, not filled with the nearest-sounding instruction.

### Diagnostics with non-English terms

Request (Ukrainian): "перевір кеш і конкуренцію, нічого не змінюй" ("check the cache and concurrency; do not change anything"). Translate to canonical English nouns as proposed terms, never as declared aliases: `cache expiry`, `thread safety`. Run one `tags --query` per facet first (`tags --query cache expiry --catalog <snapshot>`, then `tags --query thread safety --catalog <snapshot>`); when the dictionary has no exact tag for a facet, search its literal terms, and if no selectable atom covers the facet at the saturation stop, record a coverage gap — a neighbouring capability's atoms are not evidence for this facet, however their titles read. Transcribe the translated terms into the report intents (with the declared capability/pattern when a tag fallback was used) so the receipt checks that declared choice.

## Translation and combination rules

Record any translation from a task phrase into a query term explicitly; it is a proposed search term, not an undeclared dictionary alias. Search distinct intents separately when they need different tags: selectors on different axes in one `search` are combined, so combining a review capability with a test-design pattern can suppress both intents. For example, search review and verification separately against the same catalog and profile, merge candidates by instruction ID, and select the applicable IDs for one `get`. Do not treat an empty intersection as proof that either intent has no instructions. Check each selected instruction against the actual target, applicability, exclusions, and proof requirements. Shared keywords and a high lexical score alone do not establish that it is needed.

When the intent is a project-specific procedure whose owner is a project instruction — a development lifecycle, a testing contract, an installation guide — read that owner directly; the catalog covers reusable practice, not the project's own mechanics.

## Retrieval troubleshooting

The canonical procedure remains `SKILL.md`; this table only diagnoses its signals.

| Symptom | Meaning | Action |
|---|---|---|
| `resolved:` names a tag that does not fit the intent | A lexical hypothesis, not a decision | Do not compose. Run `tags --query` with the same 3-6 nouns, then search the chosen tag with `--capability` or `--pattern`. |
| `no capability or pattern matched` | No dictionary match | Do not repeat the same phrase. Run `tags --query`; for a non-English phrase use its canonical English nouns until an alias exists. |
| `weak match` | Only a generic action word matched | Treat as unresolved. Search one of the printed `nearest tags`. |
| `ambiguous:` | The winner and runner-up cover different specific terms | Treat as unresolved for composition. Run `tags --query`; `--strict` returns exit 3. |
| `pattern=... (default for capability)` | A frequency default, not query evidence | Use the pattern only when it is independently intended. |
| `flag --query is not valid for search` | `search` has no free-text flag | Use `tags --query`; `search` takes `--capability` or `--pattern`. |
| `discovery only: no --profile` | Rows are unfiltered | Pass `--profile <effective-profile.json>` before composing a bundle. |
| `get` says the value is a capability or pattern | A tag was sent as an instruction ID | Run the `search --capability` or `--pattern` command it prints. |
| The expected ID is not in any row | The ID was reconstructed from a title | Page the same search or search again; never invent an ID. |