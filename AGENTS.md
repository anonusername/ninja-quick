# ninja-quick — AI Agent Instructions

## Project Overview

Cross-platform (Windows/macOS/Linux, via `electron-builder`) desktop client that wraps
[poe.ninja](https://poe.ninja/) functionality with:

1. **POE 1 / POE 2 game switcher** — toggle between Path of Exile 1 and Path of Exile 2 contexts (mirrors the tab UI on poe.ninja, where URLs switch between `/poe1/...` and `/poe2/...`). **POE 2 is the priority/default game.**
2. **Unified search field** — single text input that searches across all categories on the site (items, currency, builds, atlas nodes, etc.)

## Key Design Decisions & Conventions

### Game Switching Pattern

The poe.ninja site uses URL-based game context:
- POE 1 URLs: `https://poe.ninja/poe1/...`
- POE 2 URLs: `https://poe.ninja/poe2/...`

The switcher toggles the base path segment (`poe1` ↔ `poe2`). All search queries and navigation should respect the active game context. Several visual themes are available (Settings → Theme) — see the `THEMES` array in `renderer/renderer.js` and the matching `:root[data-theme="..."]` blocks in `renderer/styles.css` for the current list; **Ledger** (gold/ember/steel/violet, drawn from PoE's own material world) is the default. Each theme still distinguishes POE 1/POE 2 with its own accent color, read live from CSS custom properties (`--accent`, set per game in `applyThemeColors`), not hardcoded in JS.

### Search Behavior

- Single text field triggers searches across **all categories** simultaneously
- Results grouped by category with clear section headers
- Active game context filters results to the selected POE version only
- A permanent left sidebar (mirroring poe.ninja's own economy-page nav) lists every category;
  clicking one immediately shows its full item list (auto-fetching first if needed) and stays
  "sticky" until a different category is clicked or the game switches — clicking the same
  (already-active) category again exits back to the overview
- Any category with no data yet (never fetched, or fetched but genuinely empty) shows an inline
  refresh icon (⟳) directly on its sidebar row (`renderCategorySidebar` in `renderer.js`), so users
  can force a refresh without first navigating into that category — backed by the same
  `fetch-category` IPC / `refreshCategoryNow` used by the per-category refresh button in the
  results view

### Super categories + "Search All"

`SUPER_CATEGORIES` (renderer.js) is a registry of `{ key, label, games?, match(slug) }` entries that
merge several sidebar categories into one clickable, flattened, sorted view (e.g. "All Uniques",
"All Augments", "All Gems" — separate POE1/POE2 entries since the two games group differently).
`"search-all"` is a special catch-all entry (`match: () => true`) that is **excluded** from the
normal per-category matching scan in `renderCategorySidebar` (a catch-all placed in that scan would
swallow every other super category before its own `match()` ever ran) and instead rendered as its
own standalone header, unconditionally first. The sidebar renders **super categories first, then
ungrouped categories** below them.

`categoryScope` is never `null` — deselecting a category/super-category, or switching games, falls
back to `SEARCH_ALL_SCOPE` rather than a bare "nothing selected" state, which is what makes the
search-bar placeholder always lead with the current category/super-category name. With an *empty*
query, Search All still shows the Favorites/Recent-Searches overview (`showOverview()`) rather than
dumping every item — the full merged list only appears once you actually search, or explicitly
click the Search All header (which always re-renders its list, unlike every other super category's
click-to-toggle behavior, since there's nothing to "toggle off" to).

### Favorites + recent searches (v1.1.8)

- The `search-all` entry is labeled **"Search All/Favs"**. `buildFavoritesSection(query)` renders ★
  Favorites first in both the overview and the Search All merged list (query-filtered there).
- `refreshFavoriteCategories(game)` re-fetches the favorited categories only from **explicit entry
  points**: clicking Search All/Favs (`selectSuperCategory`), `switchGame`, and once at app start
  (in-flight deduped, not rate-limited). **Never call it from `showOverview`/`renderForQuery`**: those
  re-run on every background-fetch progress tick, which hammered poe.ninja into rate-limiting.
- `writeCategoryToCache` (main.js) refuses to overwrite a populated category with an empty result. A
  throttled poe.ninja response is `[]`, not an error, so without this guard a refresh could blank
  cached prices. `getFavoriteItems` returns unresolved
  favorites as `{missing:true, reason}` → greyed placeholder rows, so pins never silently vanish.
- **Value + rates (v1.1.9):** every price sort uses `normalizedAmount(item, effectiveRates(gameData))`
  (rows come in mixed units — PoE2 stash uniques are often Exalted, exchange rows Divine); an
  unconvertible row returns `null` and sorts last. `effectiveRates` uses `__meta.rates` when populated,
  else derives a table from the cached currency rows (Divine/Exalted/Chaos Orb). `getExchangeRates`
  returns `null` when unknown and `writeRatesToCache` never replaces a populated table with an
  unknown/empty one. Movers render **only** in the Top Gainers/Losers view (not the overview or
  Search All/Favs); with unknown rates `getMovers` skips its value floor instead of dropping all.
- **Search + row signals (v1.1.9):** every query check goes through `itemMatches(item, query)` (name **or**
  `description.baseType`; Fuse fallback indexes both). `isEarlyData` (<3 non-null trend points, nonzero
  change) adds a "new" badge; never filter movers by it — on a new league that would empty them.
  `isThinListing` (stash `listings` < 5, exchange `volume === 0`, no signal → not thin) dims prices and,
  with Settings `ninja_hide_thin`, hides rows from **empty-query browse lists + movers only** — never
  typed searches, favorites or Mechanic Rewards. `altValuesText` is the price cell's `title`
  (Divine/Exalted/Chaos equivalents minus the unit displayed). `normalizedAmount` returns the raw amount
  when there's no rate table at all, `null` only for a row a present table can't convert.
- **Top Gainers/Losers view:** `top-movers` is a standalone super category (`match: () => false`,
  rendered under Search All/Favs, excluded from the matching scan like `search-all`). `renderTopMoversView`
  shows Favorites + `getMovers(gameData, rates, Infinity, query)` (50 each, Show more); it's a favorites
  scope (`isFavoritesScope`) so `refreshFavoriteCategories` re-renders it.
- **Self-filling mechanics + new-category notice:** a consumable spec may be `{match: {names, categories}}`
  (case-insensitive regexes) instead of `{category}` — `resolveConsumables` scans every cached category
  (slug/label hit → whole category; else name hits), rows tagged "auto-matched"; a mechanic's optional
  `expected` list shows "Waiting for poe.ninja to list…" when the unfiltered result is empty (PoE2
  `conquerors`). `lib/category-diff.js` keeps a cumulative `__categories.seen` (seeded silently on first
  discovery) and recent `added` entries → info banner + 7-day sidebar "new" tag (acknowledged in
  `ninja_seen_categories_<game>_<league>`); the sidebar list is re-read once when a background full fetch
  completes, keeping the old list on error. `NINJA_OFFLINE_ONLY=1 npx electron test-integration.js` runs
  only the offline mechanic block.
- `start-fetch`/`startFetch(game, league, priority)` take the favorited slugs; `runFullFetch` fetches
  them first (pacing unchanged).
- Recent searches are **per game** (`ninja_recent_searches_poe1/_poe2`, 8 each; the legacy shared
  key is migrated into both once by `migrateRecentSearches`) and shown in a persistent
  `#recent-searches-bar` under the search field, with per-game Settings toggles
  (`ninja_recent_bar_poe1/_poe2`, default on). Re-running a search moves it to the front;
  `switchGame` replays the leftover query with `suppressRecentPush` so it isn't recorded in the other
  game.

### Item-description tooltips + base type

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

### Mechanic Rewards (POE1 + POE2)

A per-game view (sidebar entry "⚔ Mechanic Rewards", a **multi-select** mode distinct from the
single-select `categoryScope` — checkbox per mechanic + Select All/None, a grouping toggle, a value
sort, and a "Consumables only" filter; see the "View controls" bullet below) answering *"which
endgame mechanic is worth farming, and what drops from it?"*. Available in **both games** — POE1 has
~23 mechanics (Atziri, Shaper & Elder, Sirus, Exarch & Eater, Maven, Delve, Incursion, Sanctum,
Abyss, Blight, Delirium, Ultimatum, Ritual, Heist, Expedition, Legion, Labyrinth, Synthesis, Essence,
Bestiary, Breach, plus Betrayal and Covens since 3.30), POE2 has ~10 (Breach, Ritual, Delirium, Expedition, Abyss, Essence, Trial of the
Sekhemas, Trial of Chaos, Arbiter of Ash, and the **Vaal Temple** — Atziri, the Red Queen). It lists
each mechanic's tradeable **consumable** categories plus its
mechanic-boss / pinnacle-boss / encounter-**locked** uniques (world drops like Mageblood are
intentionally excluded), and ranks mechanics by **top single-drop value** — the most expensive locked
drop in the pool, normalized to the league's primary currency.

**That ranking is an explicit MARKET-PRICE heuristic, not expected value** — poe.ninja publishes no
drop rates, so the UI labels it *"top single-drop value (market price, not drop rate)"*. Don't
"improve" it into a fake expected-value number.

- **Data**: `data/mechanic-drops.json` (committed, hand-verified), keyed game → mechanic →
  `{ label, consumables: [{category, ids?}], sources: [{name, kind, uniques[]}] }`.
  `kind ∈ pinnacle-boss | mechanic-boss | encounter`. `consumables[].category` is a poe.ninja slug
  (must exist in `lib/categories.js`); a bare `{category}` means the whole category, `{category, ids}`
  restricts to specific rows and is **only valid for exchange-family categories** — their ids are
  stable slugs; `unique-*` (stash) categories have unstable per-league numeric ids, so their drops
  are expressed as source `uniques` matched by **name** instead.
- **Ranking lives in the renderer** (`renderer/renderer.js`'s Mechanic Rewards block), joining the
  static map against already-cached economy data + `__meta.rates` via `convertAmount` — **no extra
  poe.ninja request**. Cached rows carry `id` (added to `normalizeRow`) for the consumable id-subset
  filter; older caches predating that field degrade gracefully to whole-category.
- **View controls** (all persisted, view-local): a **grouping** toggle (`mechanicMergeMode`) —
  by-mechanic sections vs. one merged, value-sorted list where each row is **tagged with its
  mechanic** (`buildItemRow`'s optional `tag` param); a **content filter** (`mechanicConsumablesMode`,
  "Consumables only") that drops the boss uniques; and a **value sort** (`mechanicSortMode`, default
  `desc`) applied identically to the item rows in every mechanic and the merged list — the mechanic
  *sections* stay ordered by top-drop value regardless. The merged list omits unpriced uniques (no
  sort key); they remain in the by-mechanic view.
- **POE2 tablet detection** (`detectTabletMechanics`, renderer): POE2's map mechanics are gated by
  **Precursor Tablets** slotted into Atlas towers, and poe.ninja exposes them as the `precursor-tablets`
  category — so the tablets on the market are a live signal for *which* map mechanics are in the game
  this league. A `tablet base type → mechanic key` map (`POE2_TABLET_MECHANICS`:
  Breach/Ritual/Delirium/Abyss/Expedition, and **Temple → `vaal`**; Overseer/Irradiated are generic
  wildcards — map bosses / +area level — and are intentionally unmapped) drives two annotations: a
  **"🪧 in maps"** badge on each mechanic a tablet confirms is live, and a **gap banner** when a tablet
  exists for a mechanic key the committed map doesn't cover — which auto-catches a mechanic GGG added
  (or one we forgot to seed; Vaal was originally missing). It only **annotates + flags** — the
  hand-verified map stays the source of truth (not a tablet-derived list, so a mechanic never vanishes
  just because its tablet is absent from one economy snapshot). POE1 has no tablets; this is POE2-only.
- **POE1 specifics**: POE1's map is far broader and needs two curation transforms POE2 mostly didn't:
  (1) shared exchange categories (`fragments`, split across Atziri/Shaper-Elder/Sirus/Maven/Legion/…)
  use **`ids` subsets** (stable slugs, fetched from the live exchange endpoint) rather than the whole
  category, or the ranking ties and merge-mode triples rows; (2) wiki page-names carry `(variant)`
  suffixes (`Atziri's Splendour (Armour…)`, `Grand Spectrum (…)`) that never match poe.ninja's plain
  row names, so unique names are **stripped of trailing `(…)` and de-duped** within/across a
  mechanic's sources. Event-only sources (Endless Delve/Heist) and unpriceable `Contract:`/`Curio of`
  items are dropped.
- **Seeding**: `scripts/discover-mechanic-drops.js` queries each game's wiki Cargo API (POE1 →
  poewiki.net, POE2 → poe2wiki.net; `action=cargoquery`, the `items.drop_text` field — the only
  structured "locked-drop" signal; poedb.tw has no JSON API) into a per-game
  `data/mechanic-drops.candidate.json` (POE1 yields ~500 uniques with drop_text, POE2 ~100). Both
  wikis now sit behind a **Cloudflare JS challenge** (HTTP 200 + a "Making sure you're not a bot!"
  HTML page) that plain `net`/WebFetch requests can't pass, so the scrape drives a **hidden
  `BrowserWindow`** (real Chromium auto-solves the challenge, one window reused per run) and reads the
  JSON out of the rendered body; every request is **logged** (URL + status/size/timing) to the console
  and `data/.discover-mechanic-drops.log`. That
  candidate is **noisy** (drop_text carries HTML hoverbox markup, and items whose mod text embeds
  wikilinks over-produce bogus "sources") — it is hand-verified into the committed file, never
  shipped raw. Like `lib/categories.js`, **re-run + re-verify at each new league** (GGG adds
  mechanics/uniques). Verify unique-name coverage against the live cache; ~80%+ match is expected
  (unmatched = real uniques unlisted this snapshot, shown as "—").

### Category Data: committed baseline + live discovery layered on top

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

### League start: the empty-economy window (v1.1.7)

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
  league; `discover-currency-descriptions.js` writes a near-empty `data/item-descriptions.json` and
  `discover-api.js` wipes the hand-written "Quirks" section of `docs/api-endpoints.md`. Defer those
  until the league has prices. `test-integration.js` falls back to the first league with a populated
  currency market for its PoE1 richness checks, so CI stays green during launch week.

### Manual-refresh rate limit (release flag, currently OFF)

The per-category and per-super-category refresh icons have a built-in throttle (2 manual refreshes
per game+league+target per rolling hour, history persisted in `localStorage`; a denial uses
`showRateLimitNotice`, which also never touches `lastFetchError`). It is **disabled** by the plain
constant `REFRESH_RATE_LIMIT_ENABLED = false` in `renderer/renderer.js`, checked in
`checkRefreshRateLimit`/`recordRefresh`. It is not a user setting: flip the constant and ship a
release to turn it on. The supporting logic stays in place but does nothing until then.

### Data Source: poe.ninja's JSON API (not DOM scraping)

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

### Environment gotcha: `ELECTRON_RUN_AS_NODE`

If this env var is set to `1`, Electron runs as plain Node and `require('electron')` returns a
path string instead of the Electron API — `app`/`net`/`BrowserWindow` will all be `undefined`.
Unset it before any `npx electron ...` invocation. A **PreToolUse hook** (`guard-electron`, see
"Claude Code tooling" below) now blocks any Electron/`npm test`/`npm run` command that doesn't clear
the var, so prefix `unset ELECTRON_RUN_AS_NODE && …` on those — even when the var isn't actually set,
since the hook matches the command text, not the live environment.

## Tech Stack

### Platform: Windows/macOS/Linux Desktop — Electron v33.0.0

- Single visible `BrowserWindow` (720px wide, to fit the category sidebar) — data comes from HTTP
  requests via Electron's `net` module; a short-lived hidden `BrowserWindow` is used only for live
  category discovery (see above), not for economy data.
- Packaged and released via `electron-builder` (currently v26) — see "Releasing" below.
- `contextIsolation: true`, `nodeIntegration: false` — secure preload bridge pattern via IPC

### Releasing

`CHANGELOG.md`-driven versioning: bump `version` in `package.json`, add a `CHANGELOG.md` entry,
commit, then `git tag vX.Y.Z && git push origin vX.Y.Z`. That tag push triggers
`.github/workflows/release.yml`, which runs the integration test suite then builds all three OSes
via `electron-builder --publish always` and publishes a GitHub Release with installers +
`latest*.yml` auto-update manifests. `electron-builder`'s GitHub publish target defaults to
`releaseType: "draft"` — this repo sets `releaseType: "release"` in `package.json`'s
`build.publish` config so tags publish with no manual step. CI pins `actions/checkout`/
`actions/setup-node` to majors that declare the `node24` Actions runtime, and uses
`node-version: 22` (current LTS) because `electron-builder@26`'s `@electron/rebuild`/`node-abi`
dependencies require Node `>=22.12.0`.

`build-windows-release.ps1` (repo root) builds a local Windows installer + portable exe without
publishing — useful for a quick smoke-test build; pass `-SkipInstall` to build against whatever's
already in `node_modules` instead of running `npm ci` first.

### Architecture

| File | Purpose |
|------|---------|
| `main.js` | Main process — creates the window, IPC handlers for data fetching & caching, live category discovery caching/TTL, `open-external` (opens poe.ninja links in the system browser), and the **web-request debug window** (a `session.defaultSession.webRequest` capture streamed to a separate window; `toggle-request-debug` IPC), the **system tray** (Show/Hide + Quit), the optional **global show/hide hotkey** (Ctrl/Cmd+Shift+Space, `setHotkeyEnabled`), the **application menu** (standard roles + a Help → "About ninja-quick" item that sends `show-about` to the renderer's own About modal; version via `get-app-info`), and the single-instance lock |
| `lib/ninja-api.js` | poe.ninja JSON API client — league detection, adaptive endpoint/type resolution, normalized item shape |
| `lib/category-discovery.js` | Live category-list scraper — hidden `BrowserWindow`, extracts category slugs+labels from the real economy-page nav; the freshness layer on top of `lib/categories.js` |
| `lib/categories.js` | Committed, curated category map per game — the source of truth on a fresh install; regenerate via `npm run generate-categories` |
| `preload.js` | Secure IPC bridge — exposes `ninjaApi.getCachedData()`, `getLiveCategories()`, `getLeagues()`, `startFetch()`, `fetchCategory()`, `openExternal()`, `setZoomFactor()`, `clearCache()`, `setHotkeyEnabled()`, `toggleRequestDebug()`, `isRequestDebugOpen()`, `getMechanicMap()`, `onFetchProgress()`, `onUpdateDownloaded()`, `restartToUpdate()`, `getAppInfo()`, `onShowAbout()` to renderer |
| `renderer/index.html` | Game switcher (2 tabs, POE 2 active by default), active label, search input + refresh/settings buttons, category sidebar + results area side by side |
| `renderer/renderer.js` | Pure browser-side logic — game switching, category sidebar (incl. per-row force-refresh icon + the "⚔ Mechanic Rewards" entry), the Mechanic Rewards multi-select view (grouping/merge toggle, value sort, consumables filter, POE2 tablet detection → "🪧 in maps" badge + gap banner), the exchange-rate ticker + the Top Gainers/Losers view, per-row liquidity dot / favorites gain-loss / open-on-trade (⇄), compact-density + skeleton loaders, 300ms debounced search, favorites, price alerts, settings panel (incl. the web-request debug toggle) + **Manage Alerts** sub-view, the shared error/info banner (fetch failure vs. empty new league vs. rate-limit notice), search-history dropdown + clear (×) button + Ctrl/Cmd+K / `/` focus shortcut, league-selection fallback, the About modal, fuzzy search fallback, keyboard navigation |
| `renderer/styles.css` | Ledger theme (default, PoE-material palette) plus several other selectable themes, colors only; active tab gets glow effect; focused rows get accent outline. Also owns the item-list **grid**: `.category-items` defines the column tracks, `.item-row` is a `subgrid` so columns align + autofit; `body.columns-right` / `body.density-compact` retarget those tracks/rows |
| `renderer/debug.html` · `debug.js` · `debug-preload.js` | The **web-request debug window** — a separate `BrowserWindow` (its own `contextIsolation:true` preload) that live-lists every HTTP request the app makes (method/status/type/duration/size/host/URL), with filter, Clear, and tail-follow autoscroll. Opened via Settings; capture attaches on open / detaches on close (`main.js` `webRequest`) |
| `data/item-descriptions.json` | Committed static item-description data for currency-type categories (see "Item-description tooltips" above) — regenerate with `scripts/discover-currency-descriptions.js` |
| `lib/mechanic-drops.js` | Loader for the committed mechanic→drops map (Mechanic Rewards view); reads `data/mechanic-drops.json` at require-time, served to the renderer via main.js's `get-mechanic-map` IPC |
| `data/mechanic-drops.json` | Committed, hand-verified mechanic→drops map, keyed by game (POE1 ~21 mechanics, POE2 ~10 incl. the Vaal Temple; see "Mechanic Rewards" below) — re-seed with `scripts/discover-mechanic-drops.js` |
| `CHANGELOG.md` | Version history; updated alongside every `package.json` version bump, before tagging |
| `.github/workflows/release.yml` | Tag-triggered CI: runs tests, then builds/publishes Windows/macOS/Linux via `electron-builder` |
| `build-windows-release.ps1` | Local-only Windows build helper (see "Releasing" above) |
| `scripts/discover-api.js` | Re-discovers poe.ninja's live economy-data API and regenerates `docs/api-endpoints.md` — run this if data goes empty |
| `scripts/discover-currency-descriptions.js` | Re-scrapes currency-type item descriptions into `data/item-descriptions.json` — run after a GGG patch adds new currency-type items, or if a category is missing tooltip text that poe.ninja's own site does show |
| `scripts/discover-mechanic-drops.js` | Seeds `data/mechanic-drops.candidate.json` from each game's wiki Cargo API (POE1 → poewiki.net, POE2 → poe2wiki.net; `drop_text` field) via a hidden `BrowserWindow` (both wikis are Cloudflare-gated now), logging every request — re-run + re-verify into `data/mechanic-drops.json` at each new league |
| `test-integration.js` | Integration tests against the live API — league detection, category fetch, cache round-trip, search simulation, plus offline Mechanic Rewards data/ranking checks |

### Release notes → "What's new"

`scripts/extract-release-notes.js` pulls `package.json`'s version section out of `CHANGELOG.md` (wrapped
lines joined) into `dist-notes/release-notes.md`; CI runs it `--strict` in the test job (no section → no
release) and a final `release-notes` job writes it into the GitHub **release body** with `gh release
edit`. It is deliberately **not** `build/release-notes.md`: electron-builder would bake that into
`latest*.yml`, and electron-updater's GitHubProvider only reads the release feed — where
`autoUpdater.fullChangelog = true` yields every version between the user's and the new one — when the
yml has no `releaseNotes`. `main.js` `normalizeReleaseNotes` flattens the remote HTML/array into
structured plain lines (`# vX`, `## heading`, `- bullet`, `**bold**`); the renderer builds the modal with
`createElement`/`textContent` only. The payload is persisted to `{userData}/pending-whats-new.json` and
`get-whats-new` returns it once on the first launch of that version. macOS (unsigned) gets
`update-available` with notes + a Download link (the repo URL is whitelisted in `open-external`).
**So: write the CHANGELOG section as `## X.Y.Z — date` before tagging.** Releases before 1.1.9 have
empty bodies and contribute no notes.

### App icon & system tray

`assets/ninja-quick-icon.png` (1024×1024, transparent background) is the single master icon —
`build/icon.png` is a copy of it, and `package.json`'s `win`/`mac`/`linux` build config all point
straight at that one PNG; `electron-builder` auto-converts it to `.ico`/`.icns` per-platform at
build time (no `.ico`/`.icns` binaries are committed). `assets/tray-icon.png` (32×32) is a resized
derivative of the same master. `main.js`'s `BrowserWindow` sets `icon:` explicitly so dev mode
(`npx electron . --dev`) shows the real icon too, not Electron's default.

**`scripts/generate-tray-icon.js` is obsolete** — it hand-builds a plain amber placeholder square
and would silently overwrite the real tray icon if run. Don't run it; regenerate icons only by
reprocessing `assets/ninja-quick-icon.png` (flood-fill transparency from the corners + resize, see
the git history around the icon-replacement commit for the exact script) and re-deriving
`build/icon.png`/`assets/tray-icon.png` from the result.

### Auto-update

`electron-updater` (main.js `initAutoUpdater`) checks GitHub Releases once at startup and then
every 4 hours (`UPDATE_CHECK_INTERVAL_MS`) for as long as the app stays open, stopping the repeat
checks once an update has actually been downloaded (the user already has a restart prompt at that
point). Gated by `app.isPackaged`, so `npx electron . --dev` never hits the network for this. Works
out of the box on Windows/Linux; macOS auto-update is inert until the app is code-signed and
notarized (see README's "Signing & macOS auto-update" section) — that's a documented limitation,
not a bug.

### UI Design Facts

- Game switcher: prominent top-bar tabs (POE 1 / POE 2), each game's accent color read live from
  the active theme's CSS custom properties, "Current: POE X" label below
- Category sidebar: permanent left column, super categories (incl. "Search All") first, then
  ungrouped categories, live-scraped labels, unloaded/empty categories shown greyed out with an
  inline force-refresh icon instead of an item count
- Search field: central, always accessible, 300ms debounce, case-insensitive match across all
  categories; placeholder always leads with the current category/super-category name
  (`categoryScope` is never null — see "Super categories" above)
- Results: grouped by collapsible category sections, item rows show name + base type (second line,
  when available) + sparkline + value + change %; hovering the name (not the rest of the row) shows
  the full item-description tooltip; click a row to open it on poe.ninja in the system browser
- Alert bell: outline icon by default, fills solid once a price alert is actually set on that item
  (a real SVG shape difference, not just a color change, matching the ★/☆ favorite-star pattern)
- Keyboard navigation: ArrowUp/Down moves focus through results (skips rows inside a collapsed section), Enter opens selected item
- Item rows also carry a per-row **liquidity dot** (relative volume/listing count within the category),
  a **▲/▼ since-favorited** delta, and an **open-on-trade (⇄)** button (pathofexile.com/trade). The list
  lays out as a **real grid with aligned, autofitting columns** (name · trend · price · change · tag ·
  actions): the container defines the column tracks and each `.item-row` is a `subgrid` so cells line up
  vertically across every row. The name track is `max-content`, so the column is always as wide as the
  **longest name in the list and item names are never cut off, regardless of window size** — if the
  longest name plus the data columns exceed the window, `.category-items` scrolls **horizontally**
  (`overflow-x: auto`) rather than truncating anything; the action buttons sit in an aligned column on
  the right. A Settings **left/right column** toggle (`body.columns-right`, swaps the container's
  `grid-template-columns` — its name track is `minmax(max-content, 1fr)`, still never below the longest
  name) moves the data columns to the far right; both positions stay aligned. A Settings
  **compact-density** toggle (`body.density-compact`) hides the base-type line (kept in the tooltip) and
  tightens the rows.
- A persistent **exchange-rate ticker** (Divine⇄base per game) sits under the status bar; the home
  **Top Gainers/Losers** sidebar view lists the 7-day top gainers/losers (value-floored); loading states use
  **shimmer skeletons**; **Mirror of Kalandra** is one of the selectable themes
- Settings → **"Web request debug window"** opens a separate window that live-lists every HTTP request
  the app makes (the poe.ninja API calls, the hidden category-discovery loads, the update feed, any
  host) — method/status/type/duration/size/host/URL, with a filter, Clear, and terminal-style
  tail-follow autoscroll (scroll up pauses, scroll to bottom resumes). Capture is host-agnostic and
  attaches only while the window is open. Note: this shows the **running app**'s traffic — the offline
  `discover-*` maintenance scripts run as separate processes, so their wiki requests aren't shown here
  (they log to console + their own `.log` file instead)
- **Search conveniences**: `Ctrl/Cmd+K` always focuses search; `/` does too unless you're already
  typing in an input (neither steals focus from an open modal). A **search-history dropdown**
  (prefix-filtered recent searches, `role="listbox"`) and a **clear (×)** button hang off the search
  input's wrapper.
- **Status + banner**: the status line distinguishes "no data yet" / "failed to load" / "showing
  cached data (age)"; one dismissable `#error-banner` (`role="alert"`) is shared by real fetch errors,
  the informational empty-new-league notice, and the (currently disabled) refresh rate-limit notice.
  Loading regions set `aria-busy` while the current game has a fetch in flight.
- **Manage Alerts** (Settings → Manage Alerts, `alertsViewOpen`): every price alert across both
  games, with per-alert arm/disarm, remove, and bulk enable/disable.
- **League fallback**: a saved league that poe.ninja no longer lists (retired temp league) falls
  back to the first league poe.ninja lists (the current temp league) in `detectLeagues`, instead of
  loading an empty view.
- Sidebar category rows are keyboard-reachable; rows that also show the inline ⟳ action avoid
  nested-button ARIA.
- **Tray / hotkey / About**: the app lives in the system tray (click toggles the window), an optional
  global **Ctrl/Cmd+Shift+Space** show/hide hotkey (Settings), and Help → About ninja-quick opens an
  in-app About modal (version from `app.getVersion()`, never hardcoded).
- **Screenshots** of every major feature, theme, and toggle live in `docs/screenshots/` (captured
  with the `run-ninja-quick` driver; `sswin` screenshots secondary windows like the debug window).
  Re-capture the affected ones when a UI change makes them stale.

## Build & Run Commands

```powershell
# Install dependencies (one-time)
npm install

# Start dev server with DevTools open
npx electron . --dev

# Run integration tests (validates the API-client data pipeline)
npm test
```

## Autonomous Development Workflow

### Self-Verification Loop

**Every ~20 minutes of work, check `#codebase` to verify everything implemented so far is correct before continuing with the next plan item.** This means:

1. Read current state of key files (main.js, lib/ninja-api.js, renderer.js, test-integration.js, etc.)
2. Run integration tests (`npm test`) and confirm they pass
3. Compare actual implementation against the plan — are features complete? Any regressions?
4. Fix any issues found before moving to the next task

**Do NOT stop after verification — immediately continue implementing the next item in the plan.** The check is a checkpoint, not a pause point.

### Testing Policy

- **You do all testing yourself.** Never ask the user to run tests or verify results.
- Integration tests should be structural (row counts, uniqueness, value coverage) — never assume specific item names, leagues, or endpoint shapes will always be the same; poe.ninja's API is undocumented and can change.
- If a test fails, diagnose and fix before proceeding. If the failure looks like poe.ninja changed its API shape, re-run `scripts/discover-api.js` first.

## Claude Code tooling (agents, skills, hooks, MCP)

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

## Potential Pitfalls

- poe.ninja may rate-limit or block automated requests; background refreshes are deliberately spread over roughly an hour (POE2's categories first) even though individual requests are fast — don't remove that pacing.
- POE 2 content structure differs from POE 1 — some categories exist only in one game, and the same category can live behind a different endpoint family/type-name convention per game; handle missing sections gracefully (return `[]`, don't throw).
- Game context and league state must persist across sessions so the user doesn't need to re-select on every launch.
- poe.ninja's API is a live third-party surface with no published spec — treat everything in `docs/api-endpoints.md` as a snapshot, not a guarantee.
- Live category discovery is capped at once per 24h per game+league (`CATEGORY_DISCOVERY_TTL_MS` in `main.js`) — don't lower this without a reason; it's the same politeness principle as the ~1h background-refresh spread, just on a slower cadence since categories change far less often than prices.
