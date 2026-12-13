# File-by-file architecture

Detail split out of [AGENTS.md](../../AGENTS.md), which holds the rules and the index. Read this when your task touches this area.

## Architecture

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

## Platform: Windows/macOS/Linux Desktop — Electron v33.0.0

- Single visible `BrowserWindow` (720px wide, to fit the category sidebar) — data comes from HTTP
  requests via Electron's `net` module; a short-lived hidden `BrowserWindow` is used only for live
  category discovery (see above), not for economy data.
- Packaged and released via `electron-builder` (currently v26) — see "Releasing" below.
- `contextIsolation: true`, `nodeIntegration: false` — secure preload bridge pattern via IPC


## Potential Pitfalls

- poe.ninja may rate-limit or block automated requests; background refreshes are deliberately spread over roughly an hour (POE2's categories first) even though individual requests are fast — don't remove that pacing.
- POE 2 content structure differs from POE 1 — some categories exist only in one game, and the same category can live behind a different endpoint family/type-name convention per game; handle missing sections gracefully (return `[]`, don't throw).
- Game context and league state must persist across sessions so the user doesn't need to re-select on every launch.
- poe.ninja's API is a live third-party surface with no published spec — treat everything in `docs/api-endpoints.md` as a snapshot, not a guarantee.
- Live category discovery is capped at once per 24h per game+league (`CATEGORY_DISCOVERY_TTL_MS` in `main.js`) — don't lower this without a reason; it's the same politeness principle as the ~1h background-refresh spread, just on a slower cadence since categories change far less often than prices.
