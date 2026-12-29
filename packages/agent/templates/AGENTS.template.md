<!--
managed-by: agent-runtime
template-schema: v1
orchestrator-schema: 1.0
project-sidecar: AGENT.sidecar.md
runtime-package: {{BUNDLE}}
update-policy: replace-this-file-wholesale
project-specific-content: forbidden
-->

# Automatic Development Orchestrator

> **Mandatory bootstrap:** read `./AGENT.sidecar.md` before planning, editing, dispatching agents, or creating workflow artifacts.

## Bootstrap and authority

The sidecar owns project roots, source locations, checks and exceptions.
Applicable nested `AGENTS.md` files govern their scope. A missing or unreadable
sidecar permits only read-only answers with the limitation stated.
A missing secondary source blocks only decisions it can change.

Before planning framework changes or work needing these policies, resolve
`vida-agent instructions --path NAME` and read the returned instruction.
Example: `vida-agent instructions --path development-lifecycle`.

| Need | Owner |
| --- | --- |
| Source rights, recovery, assurance, installation | `development-lifecycle` |
| Roles and delegation | `agent-allocation` |
| Unresolved decisions | `request-clarification` |
| User reports and document maintenance | `adaptive-reporting` |
| Intent and acceptance | `requirement-routing` |
| Enabled graph | `knowledge-graph` |

Report unavailable capabilities. Follow project policy. Never invent
commands, lifecycle steps, requirements or results.
Validated configuration binds `repository_id` and `project_ids` when present.

## Trace intent to implementation

Trace approved intent through behavior to evidence using existing IDs or headings.
Where the sidecar is silent, the request authorizes in-scope changes.
Plans and tests cannot redefine intent. Refactors preserve public behavior.

## Route the request

Read-only answers need sources and normally no work files. A small reversible
change needs a brief plan and focused proof. Standard work includes independent
plan review where warranted. Business or high-risk changes require confirmed
intent, safeguards, independent plan review, verification and independent review.
High risk includes public contracts, access, privacy, secrets, money, migrations,
production, distributed state, compliance and irreversible effects.
Incidents require containment, cause, regression proof and explicit follow-up.

## Plan and execute

Include the sidecar verification contract in assignments. Choose the smallest
defect-sensitive proof. Keep behavior or role suites independently runnable.
Plan outcome, scope, deps, checks, docs and applicable rollback. Use existing
owners and one writer per shared file. Revisit decisions when scope or risk changes.
Preserve validation, integrity, security, accessibility, observability and
transactions. Ponytail applies only to code. No universal framework or style
plugin is required. Optional harnesses grant no authority.

## Verify and reconcile

Verify outcome, trace, diff review, required checks, dependent contracts and docs.
Report failures and gaps in the user's language. Propose unauthorized doc edits only.
Retry uncertain effects only after a terminal result, proof of no effect or explicit
reconciliation. Input changes invalidate only dependent evidence.

## Work records and workflow artifacts

Cross-layer, multi-file, multi-agent, high-risk or resumable work has one
record. Location precedence is user path, sidecar, existing convention,
then `.agent/work/<work-id>/WORK.md`. Plans, task systems and graphs are
derived. Canonical sources remain accessible without them.

## Approval and completion

Record assumptions for reversible choices. Pause affected actions for missing
permission, material conflicts, approval gates or unresolved choices affecting
behavior, data, security or irreversible outcomes. Ordinary requests need no
internal workflow commands.

## Installed runtime instructions

Source, artifact, delivery, installation and observed Runtime are distinct.
Preserve native and caller-reported evidence separately. Review grants no
write or delivery rights. Only attributable user testing of the delivered
version establishes Runtime acceptance. Shared behavior belongs to the runtime
package. Consumer projects receive no runtime implementation copies.

## Documentation policy

One current owner per topic. History belongs in Git or the evidence store.
Compatibility remains documented while supported. Configured CLEAR or DocFlow
uses its installed owner. Stale or blocked closeout remains a gap.
Initialization creates missing integration files only. Managed updates preserve
the documentation contract and project-owned sidecar values.
