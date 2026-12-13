# UI and renderer behaviour

Detail split out of [AGENTS.md](../../AGENTS.md), which holds the rules and the index. Read this when your task touches this area.

## Game Switching Pattern

The poe.ninja site uses URL-based game context:
- POE 1 URLs: `https://poe.ninja/poe1/...`
- POE 2 URLs: `https://poe.ninja/poe2/...`

The switcher toggles the base path segment (`poe1` ↔ `poe2`). All search queries and navigation should respect the active game context. Several visual themes are available (Settings → Theme) — see the `THEMES` array in `renderer/renderer.js` and the matching `:root[data-theme="..."]` blocks in `renderer/styles.css` for the current list; **Ledger** (gold/ember/steel/violet, drawn from PoE's own material world) is the default. Each theme still distinguishes POE 1/POE 2 with its own accent color, read live from CSS custom properties (`--accent`, set per game in `applyThemeColors`), not hardcoded in JS.

## Search Behavior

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

## Super categories + "Search All"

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

## Favorites + recent searches (v1.1.8)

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

## UI Design Facts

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
