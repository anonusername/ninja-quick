# ninja-quick — AI Agent Instructions

Cross-platform Electron desktop client for [poe.ninja](https://poe.ninja/) (Path of Exile 1 / 2
economy lookup): a **POE 1 / POE 2 switcher** (POE 2 is the priority/default game everywhere —
league detection, background fetch, UI) and a **unified search** across every category.

This file holds the rules and the index. Detail lives in `docs/agents/` — open the one matching
your task before editing in that area:

| Task touches… | Read |
|---|---|
| `lib/ninja-api.js`, categories, item descriptions, empty-league handling, refresh throttle | [docs/agents/data.md](docs/agents/data.md) + [docs/api-endpoints.md](docs/api-endpoints.md) |
| `renderer/*` — search, super categories, favorites, rates/sorting, row signals, layout | [docs/agents/ui.md](docs/agents/ui.md) |
| Mechanic Rewards view or `data/mechanic-drops.json` | [docs/agents/mechanic-rewards.md](docs/agents/mechanic-rewards.md) |
| Releasing, What's-new notes, auto-update, icons/tray | [docs/agents/release.md](docs/agents/release.md) |
| Which file does what | [docs/agents/architecture.md](docs/agents/architecture.md) |
| `.claude/` agents, skills, hooks, MCP | [docs/agents/claude-tooling.md](docs/agents/claude-tooling.md) |

## Glossary

- **Stash family / exchange family** — poe.ninja's two endpoint families. Stash (uniques, gems):
  rows have per-league numeric ids, `listings`. Exchange (currency, fragments, runes…): stable slug
  ids, `volume`. Which family serves a category is not predictable from its name.
- **Primary currency** — the league's display unit (`__meta.rates.primary`, e.g. Divine/Exalted/Chaos).
  Rows arrive in **mixed units**; convert with `normalizedAmount(item, effectiveRates(gameData))`.
- **Super category** — a sidebar entry merging several categories (`SUPER_CATEGORIES`); `search-all`
  ("Search All/Favs") and `top-movers` ("Top Gainers/Losers") are standalone specials.
- **Movers** — 7-day top gainers/losers; shown only in the Top Gainers/Losers view.
- **Thin listing** — too few listings (stash `listings` < 5, exchange `volume === 0`); dimmed, and
  hideable via `ninja_hide_thin`.
- **Early data / "new" badge** — < 3 trend points with a nonzero change.
- **Auto-matched** — a Mechanic Rewards row found by a `{match:{names,categories}}` regex spec rather
  than the hand-verified map.
- **Empty league** — poe.ninja lists the league but every category returns `items: []` (launch hours).
- **Throttled response** — poe.ninja returns `[]`/null (HTTP 200) when rate-limiting, not an error.
- **Live categories** — the category list scraped from poe.ninja's nav (24 h TTL), layered over the
  committed `lib/categories.js`.

## Rules

Each rule exists because it was broken once. The linked doc has the why.

**Data layer** ([data.md](docs/agents/data.md))
- Read `docs/api-endpoints.md` before touching `lib/ninja-api.js`. Endpoint family + `type` name are
  resolved **adaptively at runtime** — keep it adaptive; POE1 and POE2 disagree on naming for the
  same category. Pass the league's **display name** ("Runes of Aldur"), never its URL slug.
- Keep cached data on a bad response: `writeCategoryToCache` refuses to replace a populated category
  with an empty one, `writeRatesToCache` never replaces a populated rate table with an unknown/empty
  one, and a failed category re-read keeps the previous list.
- Missing sections return `[]` gracefully; categories exist per game.
- Politeness pacing stays: background refreshes spread over ~1 h (POE2 first); live category
  discovery at most once per 24 h per game+league (`CATEGORY_DISCOVERY_TTL_MS`). Live poe.ninja
  traffic runs from the user's own IP — keep test/probe traffic minimal.
- Category discovery bootstraps from `.../{league}/currency` (the bare league URL 404s) and uses the
  live **label**, not a slug-derived name.
- At league launch only `generate-categories` and the wiki mechanic-drops seed are useful; see the
  `reseed-league` skill before running any other reseed script.
- `REFRESH_RATE_LIMIT_ENABLED` is a release constant (currently `false`), not a user setting.

**Renderer** ([ui.md](docs/agents/ui.md))
- Game, league and view state persist across sessions (the user never re-selects on launch).
- `categoryScope` is never null — fall back to `SEARCH_ALL_SCOPE`.
- `search-all` and `top-movers` render as standalone headers, outside the per-category `match()` scan.
- Call `refreshFavoriteCategories` only from explicit entry points (Search All/Favs click,
  `switchGame`, app start) — `showOverview`/`renderForQuery` re-run on every fetch tick, and calling
  it there got the user rate-limited.
- Every price sort uses `normalizedAmount`; an unconvertible row sorts last. With no rate table at all
  it returns the raw amount.
- Query matching goes through `itemMatches` (name or base type).
- `ninja_hide_thin` hides rows from empty-query browse lists and movers only — typed searches,
  favorites and Mechanic Rewards always show everything. Movers are never filtered by `isEarlyData`.
- Informational banners (empty league, rate-limit, new category) never set `lastFetchError`.
- Item names are never truncated: the grid's name track is `max-content` and the list scrolls
  horizontally instead.
- Build remote text into the DOM with `textContent`/`createElement`, or `escapeHtml` when using
  `innerHTML`.

**Mechanic Rewards** ([mechanic-rewards.md](docs/agents/mechanic-rewards.md))
- The ranking is a labelled **market-price** heuristic (top single-drop value) — keep it that; poe.ninja
  has no drop rates.
- `{category, ids}` subsets only for exchange-family categories; stash-family drops match uniques
  **by name**. Every `consumables[].category` must exist in `lib/categories.js`.
- The committed map is hand-verified and the source of truth; wiki candidates and tablet detection
  only seed or annotate it.

**Release** ([release.md](docs/agents/release.md))
- Write the CHANGELOG section as `## X.Y.Z — YYYY-MM-DD` before tagging (CI `--strict` needs it; it
  becomes the release body and the in-app What's-new). Keep `build/release-notes.md` absent — notes
  must stay out of `latest*.yml`.
- Release only when the user says so; use the `/release` skill.
- `scripts/generate-tray-icon.js` is obsolete and overwrites the real tray icon — leave it unrun.

**Security**
- `contextIsolation: true`, `nodeIntegration: false`; the renderer reaches main only through
  `preload.js`. `open-external` stays whitelisted (poe.ninja, pathofexile.com, the repo).

**Commits**
- Commits are authored solely by the repo's git user: no `Co-Authored-By: Claude …` trailer, no
  Claude/Anthropic co-author, no "Generated with Claude" note. If Claude reaches the GitHub
  Contributors sidebar, follow [docs/github-contributor-hygiene.md](docs/github-contributor-hygiene.md).

## Environment gotcha: `ELECTRON_RUN_AS_NODE`

If set to `1`, Electron runs as plain Node and `require('electron')` returns a path string
(`app`/`net`/`BrowserWindow` undefined). Prefix every Electron/`npm test`/`npm run` command with
`unset ELECTRON_RUN_AS_NODE &&` — the `guard-electron` hook blocks the command otherwise, even when
the var isn't set (it matches command text).

## Build, run, test

```powershell
npm install                       # once
npx electron . --dev              # run with DevTools
npm test                          # integration tests — hits the live poe.ninja API
NINJA_OFFLINE_ONLY=1 npx electron test-integration.js   # offline Mechanic Rewards block only
```

- **You do all testing yourself**; never ask the user to run tests.
- Tests are **structural** (row counts, uniqueness, value coverage) — never assume specific item
  names, leagues or endpoint shapes. If data comes back empty, suspect API drift: re-run
  `scripts/discover-api.js` (or the `api-drift-checker` agent) before changing `lib/ninja-api.js`.
- To see a change in the real app, use the `run-ninja-quick` skill. Test windows go on a non-primary
  monitor or off-screen, unfocused — the user plays on the primary monitor.
- UI changes: re-capture the affected screenshots in `docs/screenshots/`.
- Every ~20 minutes of work, checkpoint: re-read the key files, run the tests, compare against the
  plan, fix regressions — then keep going.

## Claude Code tooling

Committed setup under `.claude/` (+ `.mcp.json`); full detail in
[docs/agents/claude-tooling.md](docs/agents/claude-tooling.md).
- **Subagents** (synced from the private `Internal_Agent_Instructions` repo): `ninja-data`,
  `ninja-ui`, `ninja-verify` (read-only), `api-drift-checker` (read-only).
- **Skills** (user-invocable only): `run-ninja-quick`, `release`, `reseed-league`, `agent-repo-sync`.
- **Hooks**: `guard-electron`, `warn-generated-files` (ask-gate on `docs/api-endpoints.md`,
  `lib/categories.js`, `data/item-descriptions.json`, `data/mechanic-drops.json` — prefer re-running
  the owning script), `load-instructions`, `sync-private-agents`.
- **MCP**: `context7` (committed); `github` at local scope only (token never in the repo).
