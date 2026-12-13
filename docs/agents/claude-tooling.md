# Claude Code tooling (agents, skills, hooks, MCP)

Detail split out of [AGENTS.md](../../AGENTS.md), which holds the rules and the index. Read this when your task touches this area.


This repo ships a committed Claude Code setup under `.claude/` (plus `.mcp.json`). Personal/local
config lives in `.claude/settings.local.json`, which is **not** committed.

**Subagents** — canonically sourced from the private `Internal_Agent_Instructions` repo
(`ninja-quick/agents/*.md` there), but synced into a real, working `.claude/agents/*.md` here at the
start of every session by the `sync-private-agents` hook (see Hooks below) — gitignored, never
committed, present locally whenever this machine has `gh` access to that private repo:
- `ninja-data` — the data layer (`lib/ninja-api.js`, the endpoint map, `main.js` IPC, the JSON cache).
- `ninja-ui` — the renderer (`renderer/*`) and the `preload.js` bridge.
- `ninja-verify` — read-only verification (runs the tests, drives the app, reports pass/fail).
- `api-drift-checker` — read-only; probes the live poe.ninja API against `docs/api-endpoints.md` and
  reports drift with the concrete fix (use when data comes back empty, or as a pre-release sanity check).

**Skills** (`.claude/skills/*/SKILL.md`) — all workflow skills are **user-invocable only**
(`disable-model-invocation: true`), since they have side effects:
- `run-ninja-quick` — build/launch/drive the app for verification (Playwright driver; documents the
  single-instance-lock + `--user-data-dir` workaround and the `ELECTRON_RUN_AS_NODE` gotcha).
- `release` — the full version-bump → CHANGELOG → commit → tag → push → watch-CI → verify flow
  (stays in the 1.1.x patch line by default; see README "Releasing").
- `reseed-league` — start-of-league regeneration of the committed datasets (`generate-categories`,
  `discover-api`, `discover-currency-descriptions`, `discover-mechanic-drops`) + verification.
- `agent-repo-sync` — how the `.claude/instructions.md` / subagent sync to
  `Internal_Agent_Instructions/ninja-quick/` works, and how to push a local edit upstream.

**Hooks** (`.claude/settings.json` → `.claude/hooks/*.js`, plain Node, fail-open):
- `guard-electron` (PreToolUse/Bash) — denies Electron/`npm test`/`npm run dev`/`generate-categories`
  commands that don't clear `ELECTRON_RUN_AS_NODE` (see the gotcha above). Ignores `electron-builder`
  and path/filename references.
- `warn-generated-files` (PreToolUse/Edit|Write) — an "ask" gate before hand-editing the
  script-generated / seed-then-verified files (`docs/api-endpoints.md`, `lib/categories.js`,
  `data/item-descriptions.json`, `data/mechanic-drops.json`); prefer re-running the owning script,
  the one exception being hand-verifying the mechanic-drops seed.
- `load-instructions` (SessionStart) — fetches this repo's session instructions from
  `Internal_Agent_Instructions` and injects them as context every session, the same practical effect
  CLAUDE.md's native auto-injection has, without a file literally named CLAUDE.md **or** committed
  here — gitignored, cached at `.claude/instructions.md`, permission-gated like the subagent sync
  below (silent no-op without access, falling back to a stale local cache if one exists).
- `sync-private-agents` (SessionStart) — fetches the 4 subagent files from `Internal_Agent_Instructions`
  into `.claude/agents/` if this machine has access; silent no-op otherwise.

**MCP servers**:
- `context7` (in the committed `.mcp.json`) — live library/API docs (Electron, electron-builder,
  electron-updater, etc.); no secret, safe to share.
- `github` — configured per-user at **local scope** (`claude mcp add … -s local -H "Authorization:
  Bearer <PAT>"`) so the token never enters the repo; intentionally not in `.mcp.json`.
- `chrome-devtools` — plugin-provided; allow-listed in `.claude/settings.local.json`.

**Commit attribution:** commits are authored solely by the repo's own git user — never add a
`Co-Authored-By: Claude …` trailer or any "Generated with Claude" note (see CLAUDE.md's attribution
policy, mirrored in every subagent's `## Commits` section). If Claude has already landed on the GitHub
repo's **Contributors sidebar**, [docs/github-contributor-hygiene.md](docs/github-contributor-hygiene.md)
is the removal runbook — note the sidebar is a separate co-author index from the REST `/contributors`
list, so a history rewrite + force-push alone won't clear it (a visibility-toggle reindex does).
