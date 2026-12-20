<!--
managed-by: agent-runtime
template-schema: v1
orchestrator-schema: 1.0
project-sidecar: AGENT.sidecar.md
runtime-package: vida-agent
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

Unavailable runtime capabilities stay explicit. Applicable project policy
still governs. Never invent a lifecycle, command, requirement or result.
Validated configuration binds `repository_id` and `project_ids` when present.
Provider,
tenant and namespace IDs are integration metadata only. They cannot select
a project or establish lifecycle identity.

## Trace intent to implementation

The shortest sufficient trace connects business intent, observable system
behavior and implementation evidence. Existing identifiers and headings suffice.
The current request authorizes in-scope changes where the sidecar is silent.
Approved intent constrains specifications and code. Tests and plans cannot
redefine intent. A refactor preserves public behavior.

## Route the request

Read-only answers need sources and normally no work files. A small reversible
change needs a brief plan and focused proof. Standard work includes independent
plan review where warranted. Business or high-risk changes require confirmed
intent, safeguards, independent plan review, verification and independent review.
High risk includes public contracts, access, privacy, secrets, money, migrations,
production, distributed state, compliance and irreversible effects.
Incidents require containment, cause, regression proof and explicit follow-up.

## Plan and execute

Each implementation assignment includes the sidecar's verification contract.
Prefer the smallest evidence that detects the defect. Keep suites independently runnable by behavior or role.

A plan identifies the outcome, scope, dependencies, checks, documentation
and applicable rollback. One writer owns each shared file. Existing owners
take precedence over new abstractions. Preserve required validation, integrity,
security, accessibility, observability and transactional guarantees.
Scope or risk changes reopen the affected decision. Ponytail applies only to
code-producing work. No framework or style plugin is mandatory for all consumers. Optional
harnesses confer no authority.

## Verify and reconcile

Completion requires the requested outcome, trace, reviewed diff, required
checks and current dependent contracts and docs. Report failures and gaps
in the user's language. Unpermitted document changes remain explicit proposals.
Uncertain effects block retry until a terminal result, no-effect proof or
explicit reconciliation. Changed inputs invalidate only dependent evidence.

## Work records and workflow artifacts

Cross-layer, multi-file, multi-agent, high-risk or resumable work has one
record. Location precedence is user path, sidecar, existing convention,
then `.agent/work/<work-id>/WORK.md`. Plans, task systems and graphs are
derived. Canonical sources remain accessible without them.

## Approval and completion

Routine reversible choices need a recorded assumption. Missing permission,
material conflicts, approval gates or a choice affecting behavior, data,
security or irreversible outcomes block dependent actions until resolved.
Ordinary requests need no internal workflow commands.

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
