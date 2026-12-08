# Project context

Repository: vida-agent
Selected projects: agent, plugin, powers
Runtime bundle: vida-agent
Machine configuration: agent-runtime.config.v1.yaml

This project-owned sidecar is the source map and development policy for this
repository. The repository root is the directory containing this file. Resolve
every path below against that root, including when the caller cwd is different.

## Sources, projects and ownership

| Project | Product root | Business / system sources | Code and checks |
| --- | --- | --- | --- |
| Agent | `packages/agent` | `packages/agent/docs/system-specification.md`; a separate business-requirements file is not supplied by this work | `packages/agent/src`, `packages/agent/bin`, `packages/agent/tests`, `packages/agent/TESTING.md` |
| Plugin | `packages/codex` | Separate business/system requirements are not supplied by this work | `packages/codex/package.json` declares its own commands |
| Powers | `packages/powers` | `packages/powers/AGENTS.md`, `packages/powers/docs/business-requirements.md`, `packages/powers/docs/system-specification.md`, `packages/powers/docs/acceptance.md`, `packages/powers/docs/decisions/index.md` | `packages/powers/tests`, `packages/powers/package.json` |

The active execution list for Agent, Plugin and Powers belongs to
`packages/agent/docs/next-actions.md#active-task-list`. Product specifications,
acceptance ledgers and recorded delivery evidence retain their own owners.
Agent wiki navigation belongs to `packages/agent/docs/index.md`.
Agent active thematic research is indexed by
`packages/agent/docs/research/index.md`; current decisions are indexed by
`packages/agent/docs/decisions/index.md`. Their current-state/update policy is
`packages/agent/docs/decisions/documentation/current-state-records.md`:
update the existing topic research and linked decision immediately on each
clarification, record approved decisions immediately, and keep version history
in Git. Research lanes read the base/research delta and applicable research
instructions; Root publishes their read-only findings to the product locations.
Retained raw custody evidence and UNKNOWN remain fenced in the work store.
Powers product instructions, scope gates and retained history belong to
`packages/powers/AGENTS.md`, `packages/powers/docs/next-actions.md` and
`packages/powers/docs/log.md`. The authorized implementation record is
`.agent/work/vida-powers-skills-architecture-20261102/WORK.md`; it is derived
execution evidence, not another business/system authority.

Project documentation follows `docs/agent-instructions/documentation-policy.v1.json`
where that policy applies. Powers docs retain their product-owned OKF checks.
Working artifacts: `.agent/work/`; coordination: `.agent/coordination/`.
One writer owns each shared file; Root owns this sidecar, the project profile
and integration. Preserve unrelated dirty source and retained UNKNOWN evidence.
Delivery destinations and attributable user testing need their explicit owners.

## Product instructions

Product-specific instructions live in the nested product `AGENTS.md` files. For
Powers, read `packages/powers/AGENTS.md`; it owns the product source map, role
bootstrap, explicit-profile procedure, local commands and product checks. This
sidecar owns project roots, shared ownership/policy and pointers only. Product
instructions do not define Agent runtime consumption or shared-root changes.

## Research delegation

At bootstrap, identify questions that can be researched independently. For
substantial work, delegate those questions while Root continues work that is
ready. Use the lowest-cost available model suited to the question. For VIDA
Runtime, prefer Luna (`gpt-6-luna`, `max`) for scoped code research and Devin
(`swe-2-flash-medium`) for independent evidence and closeout checks.

Give each researcher the repository, worktree, revision, question, relevant
paths, applicable instructions, read-only scope and expected evidence. Root
checks the findings and owns implementation and closeout. Keep routine
lookups local and reuse current evidence. Use the configured profile and
lifecycle owner for issued Runtime assignments.

## Environment

These are current-host observations, not product contracts. Recheck them when
the host, shell or PATH changes.

- **Platform and shell.** The host is Windows (`win32`) with PowerShell. The
  repository root is the directory containing this file; resolve every path
  from that root even when the caller cwd differs.
- **Bun.** `bun.exe` is available on PATH on the current host. The observed
  executable is
  `C:\Users\pomaz\AppData\Local\Microsoft\WinGet\Packages\Oven-sh.Bun_Microsoft.Winget.Source_8wekyb3d8bbwe\bun-windows-x64\bun.exe`.
  The product pin is `packages/powers/.bun-version` (1.4.4) and the Agent
  package keeps its own pin. Use the pinned executable when version identity
  matters; do not infer the pin from PATH.
- **Text and search.** PowerShell can misparse `^`, `|`, `*`, `!` and can
  corrupt UTF-8 or Cyrillic output in pipelines. Use `rg.exe` with explicit
  arguments, or `bun -e` / `node -e` with absolute paths, for text, encoding
  and byte checks. Do not use PowerShell pipelines for UTF-8 verification.
- **Git.** The root is a Git worktree. Commits are Root-owned; push only on a
  separate instruction. Preserve unrelated dirty source and retained evidence.

## Retrieval

The canonical procedure is `packages/powers/skills/vp-mode/SKILL.md`. These are
the project-owned locators for that procedure; keep the same catalog and profile
across the chain.

- Catalog: `packages/powers/catalog.json`
- Effective profile: `vida-project-profile.json`
- Skill directory: `packages/powers/skills/vp-mode`
- Tag discovery: `bun packages/powers/skills/vp-mode/scripts/catalog-cli.ts tags --query "<3-6 nouns>" --catalog packages/powers/catalog.json`
- First pass: `bun packages/powers/skills/vp-mode/scripts/catalog-cli.ts search --for "<3-6 terms>" --profile vida-project-profile.json --catalog packages/powers/catalog.json --strict`
- Bundle: `bun packages/powers/skills/vp-mode/scripts/catalog-cli.ts get --id <IDs from rows...> --profile vida-project-profile.json --catalog packages/powers/catalog.json`

`--strict` returns exit 3 on a weak or ambiguous resolution; do not compose from
that result. Run `tags --query` with the same terms. A `resolved:` line is a
hypothesis until a returned row supports it. Do not use `rg` over
`instructions/` as a substitute for the catalog.

## Development policy and checks

Read the product's nested AGENTS before its work. Existing lifecycle/allocation
policy references for this repository are
`packages/agent/instructions/development-lifecycle.md` and
`packages/agent/instructions/agent-allocation.md`; they remain policy owners,
not Powers bootstrap content or permission issued by the caller. A governed
runtime operation still requires its actual installed owner's bindings; source
reading and this sidecar do not manufacture them. Preserve authorization,
one-writer, CAS/lease, no-follow, UNKNOWN and user-acceptance boundaries wherever
the owning operation requires them.

### Final-state-only development

Build the one final state. Do not add transitional v2/v3 schemas, dual-read
paths, version matrices or long-lived legacy support. When a fresher successor
or replacement exists, remove the legacy path instead of preserving it. A
separate repair tool may migrate existing artifacts only as a temporary aid:
record its owner, exact beforeimage/recovery and removal condition, then delete
it and the superseded readers/fallbacks once the final state is active. Do not
create a new legacy line to avoid the migration.

For Powers use the product commands in `packages/powers/AGENTS.md`. Preserve
failures outside the assigned scope and all retained test evidence; do not weaken
gates or run mutation without authority. Code-tooling discovery uses the
configured Vex/AST route when available; absent tools require an explicit
limitation and direct current-source inspection.

Framework instructions stay with their package; project documents and records
stay project-owned. Initialization preserves this sidecar's project values.
Before any schema change affecting active artifacts, ship the bundle-owned
atomic artifact-repair owner as a temporary migration aid to the one final
state. It must not create a v2/v3 legacy line; record its removal condition and
delete it, the old reader and the fallback after activation. This project-
document adoption does not change active runtime schemas by itself.

### AI Memory

Use Vex for current source. Use AI Memory for prior project decisions,
architecture notes, gotchas, and session evidence when the service is available.

- Before planning, changing, or debugging a subsystem with prior work, use
  `memory_query` to find relevant project context. Open relevant hits with
  `memory_read_page`. Verify recalled claims against the current checkout and
  canonical project documents.
- Use `memory_briefing` for recent sessions and project context, `memory_recent`
  for recent wiki pages, and `memory_read_session_observations` for the recorded
  events of a specific session. Use `memory_status` to check service health.
- If the client forwards its lifecycle session ID, use automatic scope for the
  current project. Otherwise, pass both values from `.ai-memory.toml`, which
  declares `workspace="default"` and `project="vida-agent"` on this host.
  If MCP is unavailable and the CLI is on PATH, use `ai-memory call TOOL '<json>'`.
- Hooks capture routine activity. Use `memory_write_page` or `memory_patch_page`
  for durable knowledge only when the user asks to save or update it. Use
  `memory_handoff_begin` when the user asks to hand off the session. To resume,
  use the handoff already delivered at startup or fetch it with
  `memory_handoff_list` and `memory_handoff_accept`.
