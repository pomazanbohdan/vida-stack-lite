# Project context

Repository: vida-agent
Selected projects: agent, plugin, powers
Runtime bundle: vida-agent
Machine configuration: agent-runtime.config.v1.yaml

All paths are repository-relative. Nested product instructions govern only that product. Runtime consumption
and shared-root changes keep their own authority. Framework instructions
belong to the package. Initialization preserves project sidecar values.
Delivery destinations require an explicit owner.

## Sources, projects and ownership

| Project | Product root | Business / system sources | Code and checks |
| --- | --- | --- | --- |
| Agent | `packages/agent` | `packages/agent/docs/system-specification.md`; a separate business-requirements file is not supplied by this work | `packages/agent/src`, `packages/agent/bin`, `packages/agent/tests`, `packages/agent/TESTING.md` |
| Plugin | `packages/codex` | Separate business/system requirements are not supplied by this work | `packages/codex/package.json` declares its own commands |
| Powers | `packages/powers` | `packages/powers/AGENTS.md`, `packages/powers/docs/business-requirements.md`, `packages/powers/docs/system-specification.md`, `packages/powers/docs/acceptance.md`, `packages/powers/docs/decisions/index.md` | `packages/powers/tests`, `packages/powers/package.json` |

[Active tasks](packages/agent/docs/next-actions.md#active-task-list) own priority.
[Agent docs](packages/agent/docs/index.md) link [research](packages/agent/docs/research/index.md)
and [decisions](packages/agent/docs/decisions/index.md). Clarifications and approvals
belong immediately in the existing linked topic under the
[current-state policy](packages/agent/docs/decisions/documentation/current-state-records.md).
Git owns history. Root publishes research. The applicable documentation policy is
`docs/agent-instructions/documentation-policy.v1.json`.

Powers owns its bootstrap, profile, OKF checks, queue and log under `packages/powers`.
Its implementation record is `.agent/work/vida-powers-skills-architecture-20261102/WORK.md`.
Work records in `.agent/work/` and coordination in `.agent/coordination/` are derived.
Raw evidence and UNKNOWN remain fenced.

## Agent development entry

One [Agent leaf](packages/agent/docs/next-actions.md#agent) = one AC, implementation
and minimal sufficient proof under the [task contract](packages/agent/TESTING.md#development-task).
The same contract covers decomposition, assignment and review. Specialist sections
apply only to affected boundaries.

## Research delegation

Substantial independent questions go to the lowest-cost suitable authorized
researcher. Scope includes repository, worktree, revision, question, paths,
base and research delta, read-only boundary and expected evidence. Routine
lookups stay local. Root verifies findings and owns integration and closeout.
VIDA Runtime defaults are Luna max for research and Devin for evidence,
subject to user authorization and the configured allocation profile.

## Environment

Agent scratch artifacts go under `D:\temp\<task-slug>`; system `%TEMP%` is forbidden
for agent work (slow writes). Clean up your own scratch when a task completes or
hands off; retained evidence belongs in `.agent/work/` or `.lane-scratch/`.

Windows PowerShell. Bun identity comes from each product pin, never PATH.
Byte and UTF-8 verification uses absolute-path rg.exe or Bun/Node reads outside PowerShell pipelines. Root owns shared configuration and commits. One
writer per file. Unrelated edits remain intact. Push requires separate instruction.

## Retrieval

[vp-mode](packages/powers/skills/vp-mode/SKILL.md) owns retrieval against
`packages/powers/catalog.json` and `vida-project-profile.json`. A weak or
ambiguous strict result (exit 3) needs tag resolution and a supporting row.
Raw instruction search cannot establish a match.

## Development policy and checks

The installed lifecycle and allocation owners govern issued work. For repository
changes, read matching sections in `packages/agent/instructions/` on demand.
Source revisions cannot grant installed Runtime authority.
Authorization, CAS, lease, no-follow, UNKNOWN, independent assurance and attributable user acceptance
remain mandatory. Mutation requires authority. Existing failures remain visible.

### Final-state-only development

For version zero, build and verify one current path from clean initialization.
The owner authorizes recreating generated state and removing obsolete code,
schemas, migrations, revision readers and compatibility tests. Update current
callers together. Preserve user data and retained evidence. Never transfer old
permissions into a fresh workspace. Current CAS revisions, leases, recovery
and replay checks still protect active work.

Vex owns discovery, ast-grep structural rules. Index hits require current
source verification. Empty results cannot prove absence. Windows ast-index
`--in-file` requires backslashes. One owner refreshes Vex and ast-index after edits,
rebuilding for same-size or same-second edits. Frozen verification excludes
watchers and queries. Unavailable tooling requires direct inspection and disclosure.
