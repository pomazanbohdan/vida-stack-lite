# Request clarification

Record reversible assumptions. Pause affected actions for missing permission,
material conflicts, approval gates or unresolved choices affecting behavior,
data, security or irreversible outcomes.

Current user decisions and approved BR/SR/AC own intent. Clarification is
derived evidence. The host question tool carries human decisions. Missing
capability is a GAP. No timeout, inferred answer or silence resolves a question.
Only dependent work waits. An attributable answer or explicit owner disposition is mandatory.

## Gap analysis

A material gap records criticality, acceptance impact, owner, dependencies,
candidate values and retrievability. Classes are `missing`, `ambiguous`,
`conflicting`, `inferred_unconfirmed`, `retrievable`, `blocked` and `ready`.

- `ask` for intent, priority, sensitive policy, irreversible choices, material
  alternatives or unresolved authority conflicts.
- `retrieve` verifiable facts from allowed sources. Retrieval cannot settle intent.
- `infer` only reversible low-impact assumptions with provenance and review condition.
- `proceed` when acceptance is unaffected.
- `block` unsafe action or invented evidence.

## QuestionCandidate/v1

Every material human question has one typed candidate with:

- `question_id`, `work_id`, target fields and `source_revision`;
- the analyzed `gap_class` and the selected action `ask`;
- type and criticality, `blocking`, decision owner and dependencies;
- concise context with exact conflicting/evidence pointers;
- one question that owns one decision;
- why the answer is needed and impact if unanswered;
- mutually exclusive options with consequence text;
- at most one evidence-backed recommended option and its rationale;
- `allow_other` and `allow_cannot_answer` when the option space or knowledge is
  not closed;
- status `open`, then attributable `answered`, `waived` or `expired`.

`answered` requires an attributable decision. `waived` requires the decision
owner's explicit attributable waiver or separately accepted safe disposition.
`expired` records explicit withdrawal or supersession, never elapsed time.
Silence, a timer and agent inference establish none of these terminal statuses.
A material decision stays open without that attributable disposition and blocks
only its dependent work. Existing status fields and schemas remain unchanged.

The reserved selection `other` is accepted only when `allow_other=true` and its
meaning is preserved in the attributable quote. `cannot_answer` and `defer`
are answer outcomes, not decisions: they preserve quote/pointer/timestamp but
leave the candidate `open`; a blocking question therefore continues to block
seal and delivery until a decision or separately authorized safe disposition.

Supported types are `single_choice`, `multi_choice`, `yes_no_confirm`,
`numeric_range`, `date_or_deadline`, `rank_priorities`, `select_artifact`,
`select_scope`, `constrained_free_text`, `confirm_inference`,
`resolve_conflict`, `provide_source_or_file` and `permission_request`.

Do not expose invented probabilities or hidden reasoning scores. Rank candidates
by blocking/essential status, outcome impact, irreversibility, risk reduction
and dependency coverage, then subtract user effort, redundancy, latency and
privacy cost. Ask only when the expected decision value remains positive.

## User-facing template

One decision per question. Include the conflict and sources, dependent
outcome, genuine options and consequences, optional justified recommendation,
reply format and effect of no answer. Open choices stay open. A critical
conflict stands alone. Only short independent questions may share a batch of 2–5.

## Answer import

An unambiguous answer binds the user quote to `question_id` and source revision.
Corrections and new constraints remain separate. Ambiguity stays open.
Replanning invalidates obsolete questions. Completion requires resolved,
retrieved, waived or inapplicable blockers, executable acceptance, no severe
conflict and no remaining positive-value question. A reversible alternative
needs attributable acceptance or waiver. Otherwise retain the open question,
owner and evidence target.

## Adaptive implementation profile

The current session owns shared state, B/S/AC/GAP and typed answer import.
Independent retrieval may be delegated. Plan assurance, three blind reviews
and architect escalation require fresh processes. Extensions require a
repeatable measured gap and preserve provenance, authority, compact re-entry
and human decisions. Unresolved blockers prevent seal and delivery.
