# Data layer: poe.ninja API, categories, descriptions, empty leagues

Detail split out of [AGENTS.md](../../AGENTS.md), which holds the rules and the index. Read this when your task touches this area.

## Data Source: poe.ninja's JSON API (not DOM scraping)

**poe.ninja has a real JSON API** — it's just undocumented, and its legacy public endpoints
(`/api/data/*`, referenced in every older writeup about poe.ninja) now 404. The current API was
found empirically with `scripts/discover-api.js` (drives a hidden `BrowserWindow` + Chrome DevTools
Protocol to watch real network traffic) and by direct `curl` probing once the base paths were known.

**Read [docs/api-endpoints.md](docs/api-endpoints.md) before touching `lib/ninja-api.js`.** It documents
every quirk hit while building the client — most importantly:
- Two endpoint families (`.../economy/stash/current/item/overview` vs `.../economy/exchange/current/overview`)
  and which one serves a given category is **not predictable from the category name** — both families
  answer an unknown `type` with HTTP 200 and empty `lines`, not a 404.
- The `type` query value's casing/pluralization differs **between the two games for the same category**
  (POE2 plural `UniqueWeapons`, POE1 singular `UniqueWeapon`).
- `league` must be the league's **display name** ("Runes of Aldur"), not its URL slug
  ("runesofaldur") — passing the slug silently returns 200 with empty data.
- The per-row value schema differs by game *and* endpoint family (unified `primaryValue`+`core.primary`
  vs. POE1's legacy `chaosValue`/`exaltedValue`/`divineValue`).

Because of this, `lib/ninja-api.js` resolves endpoint family + type-name variant **adaptively at
runtime** (tries candidates, caches whichever one returns non-empty data per game+category) instead of
hardcoding a fixed map. **Do not "simplify" this into a static lookup table** — the two games have
already been observed to disagree with each other on the same category.

If poe.ninja changes shape again and categories start coming back empty, re-run:
```powershell
$env:ELECTRON_RUN_AS_NODE=""; npx electron scripts/discover-api.js
```
and diff the regenerated `docs/api-endpoints.md`.

## Category Data: committed baseline + live discovery layered on top

`lib/categories.js` ships a **committed, curated category map per game** — the source of truth on
a fresh install, so the app always has the correct current category list without depending on a
runtime scrape succeeding first. `lib/category-discovery.js` scrapes poe.ninja's own live
economy-page nav (via a hidden `BrowserWindow`, cached per game+league with a 24h TTL — `main.js`'s
`getLiveCategories`) as the **freshness layer on top**, overriding the committed map when poe.ninja
adds/removes a category (PoE leagues do this every few months — confirmed directly: the live POE1
list had **40 categories** vs. the committed baseline's smaller starting set). poe.ninja has no
JSON endpoint for "what categories exist" (only economy *data* for a slug you already know), so
this scrape is the one place the app still does DOM scraping — deliberately narrow in scope.

To regenerate the committed baseline (e.g. at the start of a new PoE league), unset
`ELECTRON_RUN_AS_NODE` and run `npm run generate-categories`, then commit the updated
`lib/categories.js`.

**Gotcha found building this:** the bare league URL (`/{game}/economy/{league}`) 404s outright
("That page did not exist") — the category nav only renders once you're already on a real
category page. `discoverCategories` bootstraps by navigating to `.../​{league}/currency`
specifically, since that category is confirmed present for every league in both games.
Also: poe.ninja's current display **labels** can differ from what a slug-derived name would show
(e.g. the URL slug `breach-catalyst` is now labeled "Catalysts" on the live site) — the scrape
captures the live label, not just the slug.

## Item-description tooltips + base type

Hovering an item's **name** (not the rest of the row) shows a PoE-style tooltip — base type, level
requirement, mods, flavor text — matching how poe.ninja itself presents item info. The base type is
also always shown on a second line under the name (not just on hover), so same-named variants (two
"Temporalis" rows with different underlying base types, for example) are distinguishable in the
list itself.

Two very different data sources feed this, handled in `lib/ninja-api.js`'s `extractDescription`:
- **Uniques/gems** (`stash`-family categories): the price API already returns `flavourText`,
  `baseType`, `levelRequired`, `implicitModifiers`/`explicitModifiers` per row — this data was
  simply being discarded before; no scraping needed.
- **Currency-type items** (`exchange`-family categories: Currency, Fragments, Essences, Runes,
  Omens, etc.): the price API has **none** of this data, ever — poe.ninja's own site bakes it into
  a build-time JS bundle instead, not any endpoint. `scripts/discover-currency-descriptions.js`
  scrapes this once (drives a hidden `BrowserWindow` to each category's item-detail page, reads back
  whichever `.mjs` chunk the page loaded, and parses the embedded description objects — two
  different literal formats were found in the wild, a fully-quoted JSON-style object and an
  unquoted-key/backtick-string JS-object-literal style, handled by one segment-based parser robust
  to both) into a **committed** `data/item-descriptions.json`, keyed by game → category → item id.
  `lib/ninja-api.js` reads this file at require-time; there's no runtime dependency on poe.ninja's
  page/bundle structure, only re-running the script (after a GGG patch adds new currency-type
  items) does. Missing game/category/id in that file just means no tooltip for that item — a
  graceful, expected gap (confirmed against poe.ninja's own site: some categories, like Djinn Coins
  or Skill Gems, genuinely show no description there either).

## League start: the empty-economy window (v1.1.7)

The active league is **auto-detected** from poe.ninja (`detectLeagues`; the default active league is
the first softcore temp league, resolved by the `hardcore` flag — never a hardcoded name), so a new
league needs no code change. What *does* need handling is the first hours after launch, when
poe.ninja lists the league but has published **no economy data** — every category comes back with
`items: []`:

- `hasEconomyData(gameData)` / `leagueHasNoEconomyData(gameData, game)` (renderer) distinguish a
  genuinely empty league (categories fetched, **all** empty, no fetch error) from "still fetching",
  "never fetched", and a real load failure. A partially-populated league (some priced stash items, no
  currency market yet) is **not** flagged.
- `startFetchIfEmpty` and `primeActiveLeagues` re-fetch an **all-empty** cache on every launch and
  background refresh (they used to skip any league that had cached category keys, so an empty new
  league never picked up prices once they went live).
- The overview shows a "no economy data yet" empty state instead of a never-resolving skeleton, and
  the shared banner shows an **informational** (gold, `.error-banner.info`) notice via
  `showNewLeagueNotice` — it never sets `lastFetchError`. `reevaluateBanner` re-syncs the banner on
  game/league switches (priority: real fetch error › empty-league notice › nothing).
- **Reseeding at league start is partly destructive** — see the `reseed-league` skill: only
  `npm run generate-categories` and the wiki-driven mechanic-drops scrape are safe against an empty
  league; `discover-currency-descriptions.js` merges (since 1.1.9 it no longer wipes the file, but adds
  nothing against an empty league) and `discover-api.js` wipes the hand-written "Quirks" section of `docs/api-endpoints.md`. Defer those
  until the league has prices. `test-integration.js` falls back to the first league with a populated
  currency market for its PoE1 richness checks, so CI stays green during launch week.

## Manual-refresh rate limit (release flag, currently OFF)

The per-category and per-super-category refresh icons have a built-in throttle (2 manual refreshes
per game+league+target per rolling hour, history persisted in `localStorage`; a denial uses
`showRateLimitNotice`, which also never touches `lastFetchError`). It is **disabled** by the plain
constant `REFRESH_RATE_LIMIT_ENABLED = false` in `renderer/renderer.js`, checked in
`checkRefreshRateLimit`/`recordRefresh`. It is not a user setting: flip the constant and ship a
release to turn it on. The supporting logic stays in place but does nothing until then.
