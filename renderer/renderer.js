// ════════════════════════════════════════════
// ninja-quick — Renderer Process
// Pure browser APIs + IPC via window.ninjaApi
// ════════════════════════════════════════════

// ── State ───────────────────────────────────

let currentGame = 'poe2';       // 'poe1' | 'poe2' — POE2 is the default/priority game
let detectedLeagues = { poe1: [], poe2: [] };   // [{ slug, displayName, hardcore, indexed }]
let currentLeague = { poe1: '', poe2: '' };     // stores the league SLUG
// { categorySlug: { items: [{id,name,value,changePercent,changeValue,icon,amount,unit,trend,volume,listings}], fetchedAt },
//   __meta: { rates: {primary, rates}, updatedAt } } — scoped to whichever league is
// currentLeague[game] at the time it was loaded; always reload after switching leagues.
let cachedData = {};
let fetching = { poe1: false, poe2: false };    // track in-progress fetches
let lastFetchError = { poe1: null, poe2: null }; // last startFetch/detectLeagues failure message per game, or null once a fetch succeeds
let categoryRefreshing = {};     // categorySlug -> true while a per-category refresh is in flight
// "game|league|category" or "game|league|super:key" -> epoch-ms timestamps of past manual
// refreshes, pruned to the trailing hour. Persisted (see loadRefreshHistory/recordRefresh) so
// restarting the app doesn't reset the throttle. See REFRESH_RATE_LIMIT_* below.
let refreshHistory = {};
let refreshIntervalMs = 12 * 60 * 60 * 1000;    // default 12 hours (user-configurable)
let zoomFactor = 1;              // UI scale (Settings) — see applyZoomFactor
let currentTheme = 'ledger';     // 'ledger' | 'classic' — see setTheme
// A real category slug or a super-category scope ('__super:<key>') — never null once init/
// switchGame set it to SEARCH_ALL_SCOPE (defined further down); starts null only because
// SEARCH_ALL_SCOPE isn't declared yet at this point in the file.
let categoryScope = null;
let displayUnit = 'Auto';        // 'Auto' | 'Chaos' | 'Divine' | 'Exalted' — manual currency override

// favorites[game]: Set of "category::name" keys. alerts[game]: [{category,name,threshold,direction,unit,armed}].
let favorites = { poe1: new Set(), poe2: new Set() };
let alerts = { poe1: [], poe2: [] };
let notificationsEnabled = true;
let settingsOpen = false;
let alertsViewOpen = false;   // the "Manage Alerts" sub-view within Settings (P2)
let liveCategories = { poe1: [], poe2: [] }; // [{ slug, label }] — live-scraped, see loadLiveCategories

// activeLeagues: [{ game, leagueSlug }] — which game+league combos the background refresh timer
// (startRefreshTimer) actually touches. Separate from currentLeague/currentGame (what's on
// screen): viewing a league is always on-demand regardless of whether it's active. Defaults to
// POE2 · Runes of Aldur (SC) the first time detectLeagues() resolves POE2's league list, unless
// the user has already saved an explicit setting (see applyDefaultActiveLeagues).
let activeLeagues = [];
let activeLeaguesInitialized = false; // true once loaded from storage OR a default has been applied

// Page-zoom presets (see preload.js's setZoomFactor / webFrame.setZoomFactor) — scales text,
// layout, and icons together as one true zoom, so the UI "fits" at every level rather than
// just growing text past its containers. These are the *displayed* percentages (what the
// dropdown shows and what gets persisted) — BASE_ZOOM_MULTIPLIER below is what actually gets
// applied, so the whole scale can be recalibrated without changing the menu or persisted values.
const ZOOM_OPTIONS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];
const BASE_ZOOM_MULTIPLIER = 1.25; // "100%" now applies what used to be "125%"

function applyZoomFactor(factor) {
  zoomFactor = factor;
  window.ninjaApi.setZoomFactor(factor * BASE_ZOOM_MULTIPLIER);
}

// Themes — each entry here + a matching :root[data-theme="..."] block in styles.css is all a new
// theme needs. Colors themselves are never duplicated into JS (see applyThemeColors below) — the
// CSS blocks are the only source of truth, read via getComputedStyle at the moment they're needed.
const THEMES = [
  { key: 'ledger', label: 'Ledger (default)' },
  { key: 'classic', label: 'Classic' },
  { key: 'hotdogstand', label: 'Hotdog Stand' },
  { key: 'darkmode', label: 'Dark Mode' },
  { key: 'xboxentreesixty', label: 'Xboxen TreeSixty' },
  { key: 'theduke', label: 'The Duke' },
  { key: 'funstation256', label: 'Funstation 256' },
  { key: 'oldfruit', label: 'Old Fruit' },
  { key: 'kalandra', label: 'Mirror of Kalandra' },
];
const THEME_KEYS = new Set(THEMES.map((t) => t.key));

function setTheme(theme) {
  // Object.hasOwn-equivalent check via a real Set, not a plain-object truthiness lookup — the
  // latter is spoofable by inherited Object.prototype keys like "constructor"/"toString".
  currentTheme = THEME_KEYS.has(theme) ? theme : 'ledger';
  document.documentElement.dataset.theme = currentTheme;
  localStorage.setItem('ninja_theme', currentTheme);
  applyThemeColors(currentGame); // re-applies accent/glow/divider for the new theme's colors
}

/** Row-density preference: 'comfortable' (default) or 'compact' (tighter rows, base-type line hidden —
 * kept in the hover tooltip — for ~30-40% more visible rows in the narrow window). */
function applyDensity() {
  const compact = localStorage.getItem('ninja_density') === 'compact';
  document.body.classList.toggle('density-compact', compact);
}

/** Column alignment preference. Default (left): item name takes natural width, data columns cluster to
 * its left. 'right': the name grows to push price/trend/buttons to the far right (the old layout). Only
 * affects item rows — the category sidebar is untouched. */
function applyColumns() {
  document.body.classList.toggle('columns-right', localStorage.getItem('ninja_columns') === 'right');
}

/** Shimmer skeleton placeholder rows, shown while categories/data load instead of plain "Loading…"
 * text. The shimmer animation is disabled under prefers-reduced-motion (see styles.css). */
function skeletonRows(n, cls) {
  return `<div class="skeleton-wrap">${Array.from({ length: n }, () => `<div class="skeleton-row ${cls || ''}"></div>`).join('')}</div>`;
}

const REFRESH_INTERVAL_OPTIONS = [
  { label: '15 minutes', ms: 15 * 60 * 1000 },
  { label: '30 minutes', ms: 30 * 60 * 1000 },
  { label: '1 hour', ms: 60 * 60 * 1000 },
  { label: '3 hours', ms: 3 * 60 * 60 * 1000 },
  { label: '6 hours', ms: 6 * 60 * 60 * 1000 },
  { label: '12 hours', ms: 12 * 60 * 60 * 1000 },
  { label: '24 hours', ms: 24 * 60 * 60 * 1000 },
];

/** Category entries in cachedData, skipping reserved keys. */
function categoryEntries(gameData) {
  return Object.entries(gameData).filter(([key]) => key !== '__meta' && key !== '__categories');
}

/** Reload cachedData[game] for whichever league is currently selected for that game. Cache is
 * scoped per game+league on disk, so this must be re-called any time the selected league changes
 * (or when a background fetch event might have updated the currently-viewed league's data).
 * Also refreshes the sidebar's item counts if `game` is the one currently on screen — centralizing
 * that here means every cache-reload site (fetch progress, manual refresh, background timer, a
 * single category refresh) keeps the sidebar accurate without each needing its own call. */
async function reloadCache(game) {
  cachedData[game] = await window.ninjaApi.getCachedData(game, currentLeague[game]);
  if (currentGame === game) {
    renderCategorySidebar();
    renderRateTicker();
  }
  return cachedData[game];
}

/** An item's variant label (Normal/Magic/Rare tablet, "21/23c" gem, "6L"…) or null. Older cached rows
 * lack the field entirely. */
function itemVariant(item) {
  return item && typeof item.variant === 'string' && item.variant.trim() ? item.variant.trim() : null;
}

// Favourite/alert identity. A row WITHOUT a variant keeps the legacy key `category::name` exactly (so
// previously saved favourites, baselines and alerts keep matching); a variant row appends
// VARIANT_SEP + variant. A legacy key therefore only ever matches the row whose variant is null.
const VARIANT_SEP = '\u001f';

function favoriteKey(category, name, variant) {
  return variant ? `${category}::${name}${VARIANT_SEP}${variant}` : `${category}::${name}`;
}

function parseFavoriteKey(key) {
  const sep = key.indexOf('::');
  const category = key.slice(0, sep);
  const rest = key.slice(sep + 2);
  const v = rest.indexOf(VARIANT_SEP);
  return v < 0 ? { category, name: rest, variant: null } : { category, name: rest.slice(0, v), variant: rest.slice(v + 1) || null };
}

/** True when `item` is the row identified by (name, variant) — variant null/undefined means "no variant". */
function isSameItem(item, name, variant) {
  return item.name === name && itemVariant(item) === (variant || null);
}

/** Small variant tag HTML shown beside an item name ('' when no variant). */
function variantTagHtml(item, query) {
  const v = itemVariant(item);
  return v ? `<span class="item-variant-tag">${query ? highlightText(v, query) : escapeHtml(v)}</span>` : '';
}

function loadFavorites(game) {
  try {
    const raw = JSON.parse(localStorage.getItem(`ninja_favorites_${game}`) || '[]');
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

function saveFavorites(game) {
  localStorage.setItem(`ninja_favorites_${game}`, JSON.stringify([...favorites[game]]));
}

// Gain/loss baselines run alongside the favorites Set (kept separate so membership logic is untouched):
// { [favoriteKey]: { amount, unit, league, at } } — the item's price the moment you pinned it, used to
// show ▲/▼ since. Favorites are per-game not per-league, so the baseline stores its league and is
// re-baselined when the league changes (a cross-league % is meaningless). Legacy favorites with no
// baseline are lazily baselined on first render (see favoriteDelta).
let favBaselines = { poe1: {}, poe2: {} };

function loadFavBaselines(game) {
  try {
    const raw = JSON.parse(localStorage.getItem(`ninja_fav_baseline_${game}`) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function saveFavBaselines(game) {
  localStorage.setItem(`ninja_fav_baseline_${game}`, JSON.stringify(favBaselines[game]));
}

function toggleFavorite(game, category, name, variant) {
  const key = favoriteKey(category, name, variant);
  if (favorites[game].has(key)) {
    favorites[game].delete(key);
    delete favBaselines[game][key];
  } else {
    favorites[game].add(key);
    // Snapshot the current price as the gain/loss baseline (filled by favoriteDelta if item is unknown here).
    const item = findItemInCache(game, category, name, variant);
    if (item && item.amount !== null) {
      favBaselines[game][key] = { amount: item.amount, unit: item.unit, league: currentLeague[game], at: Date.now() };
    }
  }
  saveFavorites(game);
  saveFavBaselines(game);
}

/** Locate a live item's normalized data in the current cache (used to snapshot a favorite's baseline). */
function findItemInCache(game, category, name, variant) {
  const entry = (cachedData[game] || {})[category];
  return entry && Array.isArray(entry.items) ? entry.items.find((i) => isSameItem(i, name, variant)) : null;
}

/** ▲/▼ % since the item was favorited, as an HTML span — or '' if not favorited, no baseline, a league
 * mismatch, or a unit mismatch. Lazily baselines legacy/league-changed favorites (no delta shown that
 * render, like the alert checker's arm logic). Mirrors the alert checker's unit guard. */
function favoriteDelta(category, item) {
  const game = currentGame;
  const key = favoriteKey(category, item.name, itemVariant(item));
  if (!favorites[game].has(key) || item.amount === null) return '';
  const base = favBaselines[game][key];
  if (!base || base.league !== currentLeague[game] || base.unit !== item.unit) {
    // Missing / stale-league / unit-changed → (re)baseline now, show nothing this render.
    favBaselines[game][key] = { amount: item.amount, unit: item.unit, league: currentLeague[game], at: Date.now() };
    saveFavBaselines(game);
    return '';
  }
  if (base.amount === 0) return '';
  const pct = ((item.amount - base.amount) / base.amount) * 100;
  if (Math.abs(pct) < 0.05) return '';
  const dir = pct > 0 ? 'positive' : 'negative';
  const arrow = pct > 0 ? '▲' : '▼';
  return `<span class="item-fav-delta ${dir}" title="Since you favorited it (${trimNumber(base.amount)} ${base.unit})">${arrow}${trimNumber(Math.abs(pct))}%</span>`;
}

/** Distinct category slugs behind the game's favorites (used to prioritise + refresh them). */
function favoriteCategorySlugs(game) {
  const slugs = new Set();
  for (const key of favorites[game] || []) {
    const sep = key.indexOf('::');
    if (sep > 0) slugs.add(key.slice(0, sep));
  }
  return [...slugs];
}

/** Resolve the game's favorited keys into live item data. A favorite whose item can't be resolved
 * (category not fetched yet / mid-refresh, or the item isn't priced in this league) is NOT dropped —
 * it comes back as `{category, name, missing: true, reason}` so it never silently vanishes from the
 * list. Callers that need only live items filter `!missing`. */
function getFavoriteItems(game) {
  const gameData = cachedData[game] || {};
  const result = [];
  for (const key of favorites[game]) {
    const { category, name, variant } = parseFavoriteKey(key);
    const entry = gameData[category];
    const item = entry && Array.isArray(entry.items) && entry.items.find((i) => isSameItem(i, name, variant));
    if (item) {
      result.push({ item, category });
    } else {
      const loading = !!categoryRefreshing[category] || !entry || !Array.isArray(entry.items);
      result.push({
        category,
        name,
        variant,
        missing: true,
        reason: loading ? 'loading…' : `not priced in ${leagueDisplayName(game, currentLeague[game])}`,
      });
    }
  }
  return result;
}

// ── Super categories ────────────────────────
//
// A super category groups several real categories under one sidebar box + one merged results
// view. Adding another one later is just another entry here — `match` decides which live
// category slugs belong to it; nothing else needs to change. Optional `games: ['poe1'|'poe2']`
// scopes an entry to only one game — needed once two games have same-named categories that
// shouldn't group the same way (e.g. POE1's "essences" belongs in Crafting Currency, POE2's
// "essences" doesn't belong anywhere) — omit it for an entry that's safe/desired across both.
//
// "All Uniques" groups every unique-gear category in both games: the `unique-` slug prefix
// catches most of them (the reliable signal for prefix-based matches — live-scraped *labels* can
// drift from their slug, e.g. poe.ninja relabeling `breach-catalyst` as "Catalysts"), but POE1
// specifically has outliers this alone gets wrong: `forbidden-jewels`/`shrine-belts`/
// `unique-tinctures` are unique-gear categories with no `unique-` prefix, and `unique-maps` DOES
// have the prefix but poe.ninja itself files it under Maps, not equipment — confirmed via
// research, not guessed. All three adjustments are additive/subtractive tweaks to the same one
// rule, safe for POE2 too since none of those exact slugs exist there.
const SUPER_CATEGORIES = [
  // Matches every category — deliberately NOT discovered through renderCategorySidebar's normal
  // per-category .find() scan (that loop explicitly skips this key), since a catch-all match there
  // would swallow every other super category before its own match() ever got a chance. Rendered as
  // its own unconditional entry instead — see renderCategorySidebar.
  { key: 'search-all', label: 'Search All/Favs', match: () => true },
  // Standalone like search-all (rendered right under it by renderCategorySidebar): ★ Favorites + the
  // top 7-day gainers/losers, no merged list. match() is false so it never claims a category.
  { key: 'top-movers', label: 'Top Gainers/Losers', match: () => false },
  {
    key: 'all-uniques',
    label: 'All Uniques',
    match: (slug) =>
      (slug.startsWith('unique-') && slug !== 'unique-maps') ||
      ['forbidden-jewels', 'shrine-belts', 'unique-tinctures'].includes(slug),
  },
  {
    key: 'all-augments',
    label: 'All Augments',
    games: ['poe2'],
    match: (slug) => ['idols', 'runes', 'soul-cores'].includes(slug),
  },
  {
    key: 'all-maps',
    label: 'All Maps',
    games: ['poe1'],
    match: (slug) => ['maps', 'blighted-maps', 'blight-ravaged-maps', 'unique-maps', 'valdo-maps'].includes(slug),
  },
  {
    key: 'all-gems',
    label: 'All Gems',
    games: ['poe1'],
    match: (slug) => ['skill-gems', 'imbued-gems'].includes(slug),
  },
  {
    key: 'all-gems-poe2',
    label: 'All Gems',
    games: ['poe2'],
    match: (slug) => ['uncut-gems', 'lineage-support-gems'].includes(slug),
  },
  // Consumables — one-shot items you use up for an effect (crafting currency, mechanic consumables).
  // Two game-scoped entries (like the two "All Gems") since POE1/POE2 group differently. This
  // deliberately absorbs what used to be POE1's "Crafting Currency" super and pulls delirium-orbs out
  // of "All Atlas" (see below), per the broad-scope choice.
  {
    key: 'consumables-poe2',
    label: 'Consumables',
    games: ['poe2'],
    match: (slug) => ['essences', 'omens', 'liquid-emotions', 'breach-catalyst', 'abyssal-bones', 'expedition'].includes(slug),
  },
  {
    key: 'consumables',
    label: 'Consumables',
    games: ['poe1'],
    match: (slug) =>
      ['fossils', 'resonators', 'essences', 'beasts', 'vials', 'oils', 'delirium-orbs', 'tattoos', 'omens', 'allflame-embers', 'incubators', 'artifacts'].includes(slug),
  },
  {
    key: 'all-atlas',
    label: 'All Atlas',
    games: ['poe1'],
    match: (slug) => ['scarabs', 'invitations', 'astrolabes', 'memories', 'temples'].includes(slug), // delirium-orbs moved to Consumables
  },
];

function superCategoryAppliesToGame(superCat, game) {
  return !superCat.games || superCat.games.includes(game);
}

const SUPER_SCOPE_PREFIX = '__super:';
// The universal fallback scope — categoryScope is never null; deselecting a category/super
// category, or switching games, lands here instead of a bare "nothing selected" state. This is
// what makes the search bar placeholder always lead with a category/super-category name.
const SEARCH_ALL_SCOPE = SUPER_SCOPE_PREFIX + 'search-all';
const TOP_MOVERS_SCOPE = SUPER_SCOPE_PREFIX + 'top-movers';

// The Mechanic Rewards view — a distinct MULTI-select mode (checkbox per mechanic), unlike the
// single-select category/super-category scopes above. When categoryScope holds this, renderResults
// delegates to renderMechanicsView. Available for whichever game ships a mechanic map (both POE1 and
// POE2 do; the current game's map is loaded per game). See the "Mechanic Rewards" block further down.
const MECHANICS_SCOPE = '__mechanics';

function superCategoryForScope(scope) {
  if (typeof scope !== 'string' || !scope.startsWith(SUPER_SCOPE_PREFIX)) return null;
  const key = scope.slice(SUPER_SCOPE_PREFIX.length);
  return SUPER_CATEGORIES.find((sc) => sc.key === key) || null;
}

/** The search-bar placeholder text for whatever `categoryScope` currently is — always leads with
 * the current category or super-category's label. Shared by every place that changes scope so the
 * wording can't drift between them. */
function placeholderForScope(scope) {
  if (scope === MECHANICS_SCOPE) return 'Mechanic Rewards — filter mechanics/drops…';
  const superCat = superCategoryForScope(scope);
  if (superCat) return `${superCat.label} — showing all items…`;
  const label = (liveCategories[currentGame].find((c) => c.slug === scope) || {}).label || formatCategoryName(scope);
  return `${label} — showing all items…`;
}

/** Case-insensitive substring match of the (already lowercased) query against an item's name OR its
 * base type (description.baseType) — so "bracers" finds every unique built on that base. */
function itemMatches(item, query) {
  if (!query) return true;
  const q = String(query).toLowerCase();
  if (item.name && item.name.toLowerCase().includes(q)) return true;
  const variant = itemVariant(item);
  if (variant && variant.toLowerCase().includes(q)) return true;
  const bt = item.description && item.description.baseType;
  return typeof bt === 'string' && bt.toLowerCase().includes(q);
}

/** Number of non-null points in an item's 7-day trend array (0 when absent). */
function trendPoints(item) {
  return Array.isArray(item.trend) ? item.trend.filter((v) => typeof v === 'number').length : 0;
}

/** A row whose change % rests on under 3 days of history (new league) — gets a "new" badge. Rows with
 * no trend array at all (older caches) are not flagged. */
function isEarlyData(item) {
  return Array.isArray(item.trend) && trendPoints(item) < 3;
}

/** Thinly listed: a stash row with <5 listings, or an exchange row with zero volume. No signal → false. */
function isThinListing(item) {
  if (typeof item.listings === 'number') return item.listings < 5;
  if (typeof item.volume === 'number') return item.volume === 0;
  return false;
}

/** Settings → "Hide thinly-listed items" (off by default). Only browse lists + movers honor it. */
function hideThinEnabled() {
  return localStorage.getItem('ninja_hide_thin') === '1';
}

/** "N thinly-listed hidden" footer node, or null when nothing was hidden. */
function thinHiddenNote(n) {
  if (!n) return null;
  const div = document.createElement('div');
  div.className = 'thin-hidden-note';
  div.textContent = `${n} thinly-listed hidden`;
  return div;
}

/** Tooltip text listing a row's value in the other common currencies (Divine/Exalted/Chaos), leaving
 * out the unit formatDisplayValue actually shows. '' when there's nothing to add. */
function altValuesText(item, rates) {
  if (!rates || item.amount === null || item.amount === undefined || !item.unit) return '';
  const shown = String(formatDisplayValue(item, rates) || '').trim().split(/\s+/).pop().toLowerCase();
  const parts = [];
  for (const unit of AUTO_UNIT_PRIORITY) {
    if (unit.toLowerCase() === shown) continue;
    const c = convertAmount(item.amount, item.unit, unit, rates);
    if (c === null || !isFinite(c)) continue;
    parts.push(`${trimNumber(c)} ${unit}`);
  }
  return parts.join('\n');
}

/** Flattens every item across every live category matching a super category's `match()` into
 * one [{item, category}] list, filtered by the same substring query renderResults already uses —
 * modeled directly on getFavoriteItems above, which does the same cross-category flattening. */
function getSuperCategoryItems(superCat, query) {
  const gameData = cachedData[currentGame] || {};
  const result = [];
  for (const [category, entry] of categoryEntries(gameData)) {
    if (!superCat.match(category) || !entry || !Array.isArray(entry.items)) continue;
    for (const item of entry.items) {
      if (!query || itemMatches(item, query)) result.push({ item, category });
    }
  }
  return result;
}

// ── Mechanic Rewards ────────────────────────
//
// A per-game view answering "which endgame mechanic is worth farming, and what does it drop?".
// The mechanic->drops map is a committed static dataset (data/mechanic-drops.json, via the
// get-mechanic-map IPC) listing, per mechanic: its tradeable consumable categories and its
// mechanic-boss/pinnacle-boss/encounter-LOCKED uniques (world drops like Mageblood are excluded).
// Ranking + price joins happen entirely here against already-cached economy data — no extra
// poe.ninja request (respects the app's request-pacing rules). The ranking metric is "top single
// locked-drop value" (the most expensive drop in the pool, normalized to the league's primary
// currency): an explicit MARKET-PRICE heuristic, not a drop-rate/expected-value — poe.ninja
// publishes no drop rates. The UI labels it as such.

// Per-game mechanic maps + checked sets (POE1 and POE2 have different mechanics). `mechanicMap` and
// `checkedMechanics` below are always the CURRENT game's — pointed by pointMechanicRefs() on load and
// game switch — so renderMechanicsView/pendingMechanicCategories can keep using them directly.
let mechanicMaps = { poe1: null, poe2: null };            // null = not loaded yet
let checkedMechanicsByGame = { poe1: null, poe2: null };
let mechanicMap = {};            // current game's { [key]: { label, consumables, sources } }
let checkedMechanics = new Set(); // current game's checked mechanic keys
// View prefs are shared across games (a display preference, not per-game data).
let mechanicConsumablesMode = false; // content filter: consumables only vs. consumables + uniques
let mechanicMergeMode = false;       // grouping: false = sections per mechanic, true = one merged list
let mechanicSortMode = 'desc';       // view-local value sort ('none'|'desc'|'asc'), applied to all mechanics

function loadCheckedMechanics(game) {
  try {
    let raw = localStorage.getItem(`ninja_checked_mechanics_${game}`);
    // Migrate the pre-per-game key (was POE2-only) so existing POE2 users keep their selection.
    if (raw === null && game === 'poe2') raw = localStorage.getItem('ninja_checked_mechanics');
    if (raw === null) return null; // never saved — caller applies the "all" default
    return new Set(JSON.parse(raw));
  } catch {
    return null;
  }
}

function saveCheckedMechanics() {
  checkedMechanicsByGame[currentGame] = checkedMechanics; // keep the per-game cache in sync with reassignments
  localStorage.setItem(`ninja_checked_mechanics_${currentGame}`, JSON.stringify([...checkedMechanics]));
}

/** Load the persisted Mechanic Rewards view preferences (grouping, content filter, value sort). */
function loadMechanicViewPrefs() {
  mechanicMergeMode = localStorage.getItem('ninja_mechanic_merge') === 'true';
  mechanicConsumablesMode = localStorage.getItem('ninja_mechanic_consumables') === 'true';
  const sort = localStorage.getItem('ninja_mechanic_sort');
  mechanicSortMode = ['none', 'desc', 'asc'].includes(sort) ? sort : 'desc';
}

/** Point the current-game refs at the loaded per-game caches (sync; safe once ensureMechanicMap ran). */
function pointMechanicRefs() {
  mechanicMap = mechanicMaps[currentGame] || {};
  checkedMechanics = checkedMechanicsByGame[currentGame] || new Set();
}

/** Fetch a game's committed mechanic map once (defaults to the current game); caches per game. Points
 * the current-game refs when it's the active game. Safe to call repeatedly. */
async function ensureMechanicMap(game = currentGame) {
  if (!mechanicMaps[game]) {
    let map = {};
    try {
      map = (await window.ninjaApi.getMechanicMap(game)) || {};
    } catch (err) {
      console.error(`getMechanicMap(${game}) failed:`, err);
      map = {};
    }
    mechanicMaps[game] = map;
    // First-run default: every mechanic checked. A saved (possibly empty) set is respected as-is.
    const saved = loadCheckedMechanics(game);
    checkedMechanicsByGame[game] = saved !== null ? saved : new Set(Object.keys(map));
    // A mechanic added to the committed map after the user saved a selection would otherwise stay
    // unchecked forever. Track which keys were already offered; unseen ones start checked. (Legacy
    // bootstrap — no list stored yet: only the self-filling `expected` entries count as new.)
    const knownKey = `ninja_known_mechanics_${game}`;
    let known = null;
    try { known = JSON.parse(localStorage.getItem(knownKey)); } catch { known = null; }
    if (!Array.isArray(known)) known = Object.keys(map).filter((k) => !(map[k] && map[k].expected));
    if (saved !== null) for (const k of Object.keys(map)) if (!known.includes(k)) checkedMechanicsByGame[game].add(k);
    localStorage.setItem(knownKey, JSON.stringify(Object.keys(map)));
  }
  if (game === currentGame) pointMechanicRefs();
}

/** Compile a `match` spec's regex strings (case-insensitive) once; an invalid pattern is skipped, not thrown. */
const matchSpecCache = new WeakMap();
function compileMatchSpec(spec) {
  let c = matchSpecCache.get(spec);
  if (c) return c;
  const compile = (list) => (Array.isArray(list) ? list : []).flatMap((src) => {
    try { return [new RegExp(src, 'i')]; } catch { return []; }
  });
  const m = spec.match || {};
  c = { names: compile(m.names), categories: compile(m.categories) };
  matchSpecCache.set(spec, c);
  return c;
}

/** Rows for a mechanic's consumables from the cache. `{category}` = whole category; `{category, ids}`
 * restricts to specific ids — but only exchange-family categories carry stable slug ids, and older
 * caches predate the `id` field entirely, so if no row in that category has an id we fall back to
 * the whole category rather than dropping everything.
 *
 * `{match: {names, categories}}` is the self-filling, best-effort form: every cached category whose slug
 * or live label matches a `categories` pattern is included whole; otherwise rows whose name matches a
 * `names` pattern are. Deduped by category::name; rows carry `auto: true` so the UI can tag them
 * "auto-matched" (they come from a pattern, not the hand-verified map). */
function resolveConsumables(mech, gameData, query) {
  const out = [];
  const seenAuto = new Set();
  for (const spec of mech.consumables || []) {
    if (spec.match) {
      const { names, categories } = compileMatchSpec(spec);
      for (const [category, entry] of categoryEntries(gameData)) {
        if (!entry || !Array.isArray(entry.items)) continue;
        const label = ((liveCategories[currentGame] || []).find((c) => c.slug === category) || {}).label || '';
        const wholeCategory = categories.some((re) => re.test(category) || (label && re.test(label)));
        for (const item of entry.items) {
          if (!item || typeof item.name !== 'string') continue;
          if (!wholeCategory && !names.some((re) => re.test(item.name))) continue;
          const dedupeKey = `${category}::${item.name}`;
          if (seenAuto.has(dedupeKey)) continue;
          seenAuto.add(dedupeKey);
          if (query && !itemMatches(item, query)) continue;
          out.push({ item, category, auto: true });
        }
      }
      continue;
    }
    const entry = gameData[spec.category];
    if (!entry || !Array.isArray(entry.items)) continue;
    const hasIds = Array.isArray(spec.ids) && spec.ids.length > 0;
    const anyRowHasId = entry.items.some((it) => it && it.id != null);
    for (const item of entry.items) {
      if (hasIds && anyRowHasId && !spec.ids.includes(item.id)) continue;
      if (query && !itemMatches(item, query)) continue;
      out.push({ item, category: spec.category });
    }
  }
  return out;
}

/** True when a mechanic carries `expected` items and the UNFILTERED resolution (no search query, ignoring
 * "Consumables only") finds nothing — i.e. poe.ninja simply hasn't listed them yet. Never an error. */
function mechanicIsWaiting(mech, gameData) {
  if (!Array.isArray(mech.expected) || mech.expected.length === 0) return false;
  if (resolveConsumables(mech, gameData, '').length > 0) return false;
  return !(mech.sources || []).some((s) => resolveSourceUniques(s, gameData, '').found.length > 0);
}

/** For a source's `uniques` (matched by NAME against unique-* categories): returns
 * { found: [{item, category}], missing: [name] }. A name can match multiple rows (base-type
 * variants, e.g. two "Temporalis") — all are returned so the expanded view shows each variant. */
function resolveSourceUniques(source, gameData, query) {
  const found = [];
  const missing = [];
  for (const name of source.uniques || []) {
    let any = false;
    for (const [category, entry] of categoryEntries(gameData)) {
      if (!category.startsWith('unique-') || !entry || !Array.isArray(entry.items)) continue;
      for (const item of entry.items) {
        if (item.name === name) {
          any = true;
          if (!query || itemMatches(item, query)) found.push({ item, category });
        }
      }
    }
    if (!any && (!query || name.toLowerCase().includes(query))) missing.push(name);
  }
  return { found, missing };
}

/** Normalize an item's value to the league's primary currency. Returns null when the row has no
 * amount or can't be converted (no rate table / no conversion path) — callers sort null last, so a
 * stray unconvertible row can't interleave wrongly with rows in a different unit. */
function normalizedAmount(item, rates) {
  if (!item || item.amount === null || item.amount === undefined) return null;
  // No table at all yet (rates throttled + currency not cached): raw amount, so sorting/ranking still
  // works. With a table, an unconvertible row is null (sorts last) instead of interleaving wrongly.
  if (!rates || !rates.primary || !rates.rates) return item.amount;
  return convertAmount(item.amount, item.unit, rates.primary, rates);
}

/** The exchange-rate table to use for a game's cached data: `__meta.rates` when it has a primary and
 * a non-empty rates map; otherwise one derived from the cached `currency` rows (Divine/Exalted/Chaos
 * Orb all priced in a common unit → primary = that unit, rates[id] = 1 / amount). Self-heals caches
 * whose stored table was clobbered by a throttled response. Null when neither source works. */
function effectiveRates(gameData) {
  const meta = gameData && gameData.__meta && gameData.__meta.rates;
  if (meta && meta.primary && meta.rates && Object.keys(meta.rates).length > 0) return meta;
  const rows = gameData && gameData.currency && Array.isArray(gameData.currency.items) ? gameData.currency.items : [];
  const anchors = ['divine', 'exalted', 'chaos'];
  const pick = (id) => rows.find((r) => r && r.id === id && typeof r.amount === 'number' && r.amount > 0 && r.unit);
  const anchorRows = anchors.map(pick).filter(Boolean);
  if (anchorRows.length === 0) return null;
  const unit = anchorRows[0].unit;
  const derived = {};
  for (const r of anchorRows) {
    if (r.unit.toLowerCase() !== unit.toLowerCase()) continue;
    if (r.id === unit.toLowerCase()) continue; // the primary itself
    derived[r.id] = 1 / r.amount;
  }
  if (Object.keys(derived).length === 0) return null;
  return { primary: unit, rates: derived };
}

/** The single most valuable locked drop for a mechanic (consumables + source uniques), normalized
 * to primary currency: { top: {item, category} | null, value: number | null }. */
function mechanicTopDrop(mech, gameData, rates) {
  const pool = resolveConsumables(mech, gameData, '');
  for (const source of mech.sources || []) pool.push(...resolveSourceUniques(source, gameData, '').found);
  let best = null;
  let bestVal = null;
  for (const entry of pool) {
    const v = normalizedAmount(entry.item, rates);
    if (v === null) continue;
    if (bestVal === null || v > bestVal) {
      bestVal = v;
      best = entry;
    }
  }
  return { top: best, value: bestVal };
}

const KIND_LABEL = { 'pinnacle-boss': 'Pinnacle', 'mechanic-boss': 'Boss', encounter: 'Encounter' };

// ── Active Game+Leagues ─────────────────────
//
// Distinct from favorites/alerts (which are per-game, not per-league) — a game+league combo is
// the unit background refresh operates on, so it's stored as a flat list of { game, leagueSlug }.

/** Returns null (not []) when nothing has ever been saved, so callers can tell "user explicitly
 * deactivated everything" apart from "never configured — apply the default". */
function loadActiveLeaguesRaw() {
  try {
    const raw = localStorage.getItem('ninja_active_leagues');
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((a) => a && a.game && a.leagueSlug) : null;
  } catch {
    return null;
  }
}

function saveActiveLeagues() {
  localStorage.setItem('ninja_active_leagues', JSON.stringify(activeLeagues));
}

function isLeagueActive(game, leagueSlug) {
  return activeLeagues.some((a) => a.game === game && a.leagueSlug === leagueSlug);
}

function setLeagueActive(game, leagueSlug, active) {
  if (active) {
    if (!isLeagueActive(game, leagueSlug)) activeLeagues.push({ game, leagueSlug });
  } else {
    activeLeagues = activeLeagues.filter((a) => !(a.game === game && a.leagueSlug === leagueSlug));
  }
  saveActiveLeagues();
}

/** Called once, right after detectLeagues() resolves POE2's league list, if the user has never
 * saved an explicit active-leagues setting. Picks the softcore temp league (not Standard/HC) —
 * poe.ninja's economyLeagues list puts the current temp league first, which is "Runes of Aldur"
 * as of this writing, but resolving by the `hardcore` flag rather than hardcoding a slug means
 * this survives poe.ninja renaming/rotating leagues (see docs/api-endpoints.md). */
function applyDefaultActiveLeagues(poe2Leagues) {
  if (activeLeaguesInitialized || poe2Leagues.length === 0) return;
  const defaultLeague = poe2Leagues.find((l) => !l.hardcore) || poe2Leagues[0];
  activeLeagues = [{ game: 'poe2', leagueSlug: defaultLeague.slug }];
  activeLeaguesInitialized = true;
  saveActiveLeagues();
}

/** Fetch any active game+league that has no cached data yet — the background timer only fires on
 * its interval, so a first launch needs its own priming pass. Uses getCachedData directly (not
 * cachedData[game], which only reflects whichever league is currently on screen) since an active
 * league and the viewed league are independent. */
async function primeActiveLeagues() {
  for (const { game, leagueSlug } of activeLeagues) {
    // Each game's CURRENT league is already handled by detectLeagues → startFetchIfEmpty (which
    // shares the same "no priced data → fetch" rule); skip it here so a fresh empty league isn't
    // fetched twice back-to-back on startup.
    if (currentLeague[game] === leagueSlug) continue;
    try {
      const existing = await window.ninjaApi.getCachedData(game, leagueSlug);
      // Skip only if we already have actual priced data. An all-empty cache (every category key
      // present but items:[]) is exactly what a brand-new league looks like for its first hours —
      // poe.ninja has published no economy yet. Re-fetch those on every launch (not just once)
      // so the moment prices go live the app picks them up, instead of skipping forever just
      // because empty category keys exist. See leagueHasNoEconomyData / showNewLeagueNotice.
      if (hasEconomyData(existing)) continue;
      fetching[game] = true;
      if (currentGame === game) resultsContainer.setAttribute('aria-busy', 'true');
      try {
        await window.ninjaApi.startFetch(game, leagueSlug, favoriteCategorySlugs(game));
      } finally {
        fetching[game] = false;
      }
    } catch (err) {
      fetching[game] = false;
      // Record it like every other fetch site so an active-but-off-screen league's failure surfaces
      // (as "Failed to load") when the user switches to it, instead of masquerading as an empty league.
      showError(err.message, game);
      console.error(`primeActiveLeagues(${game}/${leagueSlug}) failed:`, err);
    }
    // No on-screen re-render here: every league this loop still fetches is, by the skip above, an
    // active league that is NOT the currently-viewed one — its data lands via reloadCache in the
    // onFetchProgress handler. The viewed league is refreshed by startFetchIfEmpty.
  }
}

function loadAlerts(game) {
  try {
    const raw = JSON.parse(localStorage.getItem(`ninja_alerts_${game}`) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function saveAlerts(game) {
  localStorage.setItem(`ninja_alerts_${game}`, JSON.stringify(alerts[game]));
}

function findAlert(game, category, name, variant) {
  return alerts[game].find((a) => a.category === category && a.name === name && (a.variant || null) === (variant || null));
}

/**
 * A minimal custom prompt modal. Electron's renderer does NOT support the native
 * `window.prompt()` (it throws "prompt() is not supported.") — this is a small in-page
 * replacement with the same call shape (returns the entered string, or null if cancelled),
 * so the rest of the app can use it exactly like a native prompt would have worked.
 */
function showPromptModal(message, defaultValue) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-box">
        <p class="modal-message"></p>
        <input type="text" class="modal-input" />
        <div class="modal-actions">
          <button class="modal-cancel">Cancel</button>
          <button class="modal-ok">OK</button>
        </div>
      </div>
    `;
    overlay.querySelector('.modal-message').textContent = message;
    const input = overlay.querySelector('.modal-input');
    input.value = defaultValue || '';

    const finish = (value) => {
      overlay.remove();
      resolve(value);
    };

    overlay.querySelector('.modal-ok').addEventListener('click', () => finish(input.value));
    overlay.querySelector('.modal-cancel').addEventListener('click', () => finish(null));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) finish(null); // click outside the box cancels
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(input.value);
      if (e.key === 'Escape') finish(null);
    });

    document.body.appendChild(overlay);
    input.focus();
    input.select();
  });
}

/** A minimal custom confirm modal — sibling to showPromptModal above, for the same reason
 * (Electron's renderer has no native window.confirm() either). Resolves true/false. */
function showConfirmModal(message) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-box">
        <p class="modal-message"></p>
        <div class="modal-actions">
          <button class="modal-cancel">Cancel</button>
          <button class="modal-ok">Yes</button>
        </div>
      </div>
    `;
    overlay.querySelector('.modal-message').textContent = message;

    // Escape has to bind on `document` (there's no input field to scope it to like
    // showPromptModal does) — finish() itself always detaches it, on every dismissal path, not
    // just Escape, so it can never outlive this modal.
    const onKey = (e) => {
      if (e.key === 'Escape') finish(false);
    };
    const finish = (value) => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(value);
    };

    overlay.querySelector('.modal-ok').addEventListener('click', () => finish(true));
    overlay.querySelector('.modal-cancel').addEventListener('click', () => finish(false));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) finish(false);
    });
    document.addEventListener('keydown', onKey);

    document.body.appendChild(overlay);
  });
}

/** Help > About ninja-quick — a custom modal (not app.showAboutPanel()) so it looks and behaves
 * the same on every platform and can carry a live GitHub link. main.js sends 'show-about' when
 * the menu item is clicked (see onShowAbout wiring in the init block below); version comes from
 * getAppInfo() (main process app.getVersion()), never hardcoded here so it can't drift from an
 * actual release. */
async function showAboutModal() {
  const info = await window.ninjaApi.getAppInfo();
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box about-box">
      <img class="about-icon" src="../assets/ninja-quick-icon.png" alt="" />
      <p class="about-name">${escapeHtml(info.name)}</p>
      <p class="about-version">Version ${escapeHtml(info.version)}</p>
      <p class="about-tagline">Desktop client for poe.ninja</p>
      <div class="modal-actions about-actions">
        <button class="modal-cancel about-github">View on GitHub</button>
        <button class="modal-ok">Close</button>
      </div>
    </div>
  `;

  const onKey = (e) => {
    if (e.key === 'Escape') finish();
  };
  const finish = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };

  overlay.querySelector('.modal-ok').addEventListener('click', finish);
  overlay.querySelector('.about-github').addEventListener('click', () => {
    window.ninjaApi.openExternal('https://github.com/anonusername/ninja-quick');
  });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) finish();
  });
  document.addEventListener('keydown', onKey);

  document.body.appendChild(overlay);
}

/** Bell-icon click handler: prompts for a threshold, infers direction from the current value,
 * blank input removes the alert. A single minimal-UI interaction rather than a dedicated
 * alerts panel (see showPromptModal — Electron has no native window.prompt()). */
async function promptAlert(game, category, item) {
  const existing = findAlert(game, category, item.name, itemVariant(item));
  const label = existing
    ? `Update or remove the alert for ${item.name} (currently ${item.value}). Enter a new threshold in ${item.unit}, or leave blank to remove:`
    : `Set an alert for ${item.name} (currently ${item.value}). Enter a threshold value in ${item.unit}:`;
  const input = await showPromptModal(label, existing ? String(existing.threshold) : '');
  if (input === null) return; // cancelled

  const trimmed = input.trim();
  if (trimmed === '') {
    if (existing) {
      alerts[game] = alerts[game].filter((a) => a !== existing);
      saveAlerts(game);
      renderForQuery(searchInput.value.trim().toLowerCase());
    }
    return;
  }

  const threshold = parseFloat(trimmed);
  if (Number.isNaN(threshold)) return;
  const direction = item.amount !== null && threshold < item.amount ? 'below' : 'above';

  if (existing) {
    // Re-editing an alert via the bell icon is an explicit re-affirmation of interest in it, so
    // also re-enable it if a prior "Reset price alerts" had turned it off.
    Object.assign(existing, { threshold, direction, unit: item.unit, armed: true, enabled: true });
  } else {
    alerts[game].push({ category, name: item.name, variant: itemVariant(item), threshold, direction, unit: item.unit, armed: true, enabled: true });
  }
  saveAlerts(game);
  renderForQuery(searchInput.value.trim().toLowerCase());
}

/**
 * Check every active alert for a game against freshly loaded cache data and fire a native OS
 * notification on a crossing. `armed` prevents renotifying every refresh cycle once already past
 * the threshold; it re-arms once the value moves back to the other side (no hysteresis band —
 * an acceptable simplification, a value oscillating right at the threshold could renotify often).
 */
function checkAlerts(game, gameData) {
  if (!notificationsEnabled || alerts[game].length === 0) return;
  let changed = false;

  for (const alert of alerts[game]) {
    if (alert.enabled === false) continue; // disabled via "Reset price alerts"
    const entry = gameData[alert.category];
    const item = entry && Array.isArray(entry.items) && entry.items.find((i) => isSameItem(i, alert.name, alert.variant));
    if (!item || item.amount === null || item.unit !== alert.unit) continue;

    const crossed = alert.direction === 'below' ? item.amount <= alert.threshold : item.amount >= alert.threshold;
    if (crossed && alert.armed) {
      new Notification(`ninja-quick — ${alert.name}${alert.variant ? ` (${alert.variant})` : ''}`, {
        body: `Now ${item.value} (alert: ${alert.direction} ${alert.threshold} ${alert.unit})`,
      });
      alert.armed = false;
      changed = true;
    } else if (!crossed && !alert.armed) {
      alert.armed = true;
      changed = true;
    }
  }

  if (changed) saveAlerts(game);
}

/**
 * Fuzzy fallback for when the exact substring search finds nothing — typo tolerance, not a
 * search rewrite. Builds a fresh Fuse index over the currently-visible categories on demand
 * (only runs on the zero-results path, so the cost of rebuilding each time is negligible).
 */
function fuzzySearchAcrossCategories(categories, query) {
  if (!window.Fuse) return [];
  const flat = [];
  for (const [category, entry] of categories) {
    const items = entry && Array.isArray(entry.items) ? entry.items : [];
    for (const item of items) flat.push({ item, category });
  }
  if (flat.length === 0) return [];

  const fuse = new window.Fuse(flat, { keys: ['item.name', 'item.variant', 'item.description.baseType'], threshold: 0.35, minMatchCharLength: 2 });
  return fuse.search(query, { limit: 20 }).map((r) => r.item);
}

// Recent searches are kept per game: ninja_recent_searches_poe1 / _poe2 (max 8 each).
function recentKey(game) {
  return `ninja_recent_searches_${game}`;
}

/** One-time migration from the old shared list: seed BOTH games with it (unless a game already has
 * its own list), then drop the legacy key so history isn't lost. Runs once at init. */
function migrateRecentSearches() {
  const legacy = localStorage.getItem('ninja_recent_searches');
  if (legacy === null) return;
  for (const game of ['poe1', 'poe2']) {
    if (localStorage.getItem(recentKey(game)) === null) localStorage.setItem(recentKey(game), legacy);
  }
  localStorage.removeItem('ninja_recent_searches');
}

function clearRecentSearches() {
  localStorage.removeItem('ninja_recent_searches');
  localStorage.removeItem(recentKey('poe1'));
  localStorage.removeItem(recentKey('poe2'));
}

function getRecentSearches(game) {
  try {
    const raw = JSON.parse(localStorage.getItem(recentKey(game)) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

// Set while a re-render replays an existing query (e.g. switchGame) so it isn't recorded as a new search.
let suppressRecentPush = false;

function pushRecentSearch(game, query) {
  if (suppressRecentPush) return;
  const recent = getRecentSearches(game).filter((q) => q !== query);
  recent.unshift(query);
  localStorage.setItem(recentKey(game), JSON.stringify(recent.slice(0, 8)));
  renderRecentSearchesBar();
}

/** Persistent recent-searches chip bar under the search field (index.html #recent-searches-bar),
 * visible in every view; re-rendered from localStorage whenever the list changes. Hidden when empty. */
function recentBarEnabled(game) {
  return localStorage.getItem(`ninja_recent_bar_${game}`) !== 'off'; // default ON
}

function renderRecentSearchesBar() {
  const bar = document.getElementById('recent-searches-bar');
  if (!bar) return;
  const recent = recentBarEnabled(currentGame) ? getRecentSearches(currentGame) : [];
  bar.innerHTML = '';
  bar.hidden = recent.length === 0;
  if (recent.length === 0) return;
  const label = document.createElement('span');
  label.className = 'recent-searches-label';
  label.textContent = 'Recent:';
  bar.appendChild(label);
  recent.forEach((q) => {
    const chip = document.createElement('button');
    chip.className = 'recent-chip';
    chip.textContent = q;
    chip.addEventListener('click', () => {
      searchInput.value = q;
      renderResults(q);
    });
    bar.appendChild(chip);
  });
}

// ── Item-description tooltip ────────────────
// One singleton element reused across every hover (not created/destroyed per row) — rows fire
// mouseenter/mouseleave often while scanning a list, and this avoids churning DOM nodes for that.
let itemTooltipEl = null;

function getItemTooltipEl() {
  if (itemTooltipEl) return itemTooltipEl;
  itemTooltipEl = document.createElement('div');
  itemTooltipEl.className = 'item-tooltip';
  document.body.appendChild(itemTooltipEl);
  return itemTooltipEl;
}

/** Shows the description tooltip for a row, or does nothing if the item has no description data
 * (currency-type items poe.ninja itself has no text for, e.g. Divination Cards — see
 * scripts/discover-currency-descriptions.js). Positioned from the row's own bounding rect and
 * clamped to the viewport so it can never overflow off-screen even at the app's minimum width. */
// Some mod text (mainly Essences) is shaped "GearType(s): effect text" — e.g. "Sceptre: Allies in
// your Presence deal..." or "Body Armour (Bonded): ...". Style the gear-type label distinctly from
// the effect text. Capped at 40 chars so an ordinary mod that just happens to contain a colon deep
// in its effect text (not a short leading label) doesn't get misidentified.
function formatModText(mod) {
  const m = /^([^:]{1,40}):\s*(.+)$/s.exec(mod);
  if (!m) return escapeHtml(mod);
  return `<span class="item-tooltip-mod-gear">${escapeHtml(m[1])}:</span> ${escapeHtml(m[2])}`;
}

function showItemTooltip(row, description, variant) {
  if (!description && !variant) return;
  description = description || {};
  const tooltip = getItemTooltipEl();
  const modsHtml = description.mods && description.mods.length
    ? `<ul class="item-tooltip-mods">${description.mods.map((m) => `<li>${formatModText(m)}</li>`).join('')}</ul>`
    : '';

  tooltip.innerHTML = `
    ${variant ? `<div class="item-tooltip-variant">Variant: ${escapeHtml(variant)}</div>` : ''}
    ${description.baseType ? `<div class="item-tooltip-basetype">${escapeHtml(description.baseType)}</div>` : ''}
    ${description.levelRequired ? `<div class="item-tooltip-level">Requires Level ${description.levelRequired}</div>` : ''}
    ${modsHtml}
    ${description.flavourText ? `<div class="item-tooltip-flavour">${escapeHtml(description.flavourText)}</div>` : ''}
    ${description.corrupted ? `<div class="item-tooltip-corrupted">Corrupted</div>` : ''}
  `;
  tooltip.classList.add('visible');

  const rowRect = row.getBoundingClientRect();
  const tipRect = tooltip.getBoundingClientRect();
  const margin = 8;
  let left = rowRect.left;
  let top = rowRect.bottom + margin;
  if (top + tipRect.height > window.innerHeight - margin) top = rowRect.top - tipRect.height - margin;
  if (top < margin) top = margin;
  if (left + tipRect.width > window.innerWidth - margin) left = window.innerWidth - tipRect.width - margin;
  if (left < margin) left = margin;

  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
}

function hideItemTooltip() {
  if (itemTooltipEl) itemTooltipEl.classList.remove('visible');
}

// Unicode has no outline/filled bell pair the way ★/☆ works for favorites — 🔔 always reads as a
// solid bell regardless of color, so an inactive alert looked "filled" too. A small inline SVG
// gives a real stroke-only outline for the default state and a filled shape once an alert is set;
// `currentColor` keeps using the existing `.item-alert`/`.item-alert.active` color rules.
function bellIconHtml(active) {
  const path = 'M8 1a1 1 0 0 1 1 1v.6c2 .5 3.5 2.3 3.5 4.4v2.6l1 1.8H2.5l1-1.8V7c0-2.1 1.5-3.9 3.5-4.4V2a1 1 0 0 1 1-1Zm-1.7 12.5a1.8 1.8 0 0 0 3.4 0Z';
  const fillAttrs = active ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.2"';
  return `<svg viewBox="0 0 16 16" width="12" height="12"><path ${fillAttrs} d="${path}"/></svg>`;
}

/** Builds one item row — shared by search results and the favorites section so the two can't
 * drift apart. `query` is optional; when empty, the name is shown plain (no highlight). */
/** Official trade-site URL for an item in the current game+league. Named/stash items (they carry a
 * baseType) become a name+type search; exchange-family currency (no reliable GGG id map) falls back to
 * the league's bulk exchange page. '' if the league isn't resolved yet. */
function tradeUrl(item) {
  const leagueSlug = currentLeague[currentGame];
  if (!leagueSlug) return '';
  const league = (detectedLeagues[currentGame].find((l) => l.slug === leagueSlug) || {}).displayName || leagueSlug;
  const isPoe2 = currentGame === 'poe2';
  const base = isPoe2 ? 'https://www.pathofexile.com/trade2' : 'https://www.pathofexile.com/trade';
  const realm = isPoe2 ? '/poe2' : '';
  const baseType = item.description && item.description.baseType;
  if (baseType) {
    const q = { query: { name: item.name, type: baseType, status: { option: 'online' } } };
    return `${base}/search${realm}/${encodeURIComponent(league)}?q=${encodeURIComponent(JSON.stringify(q))}`;
  }
  return `${base}/exchange${realm}/${encodeURIComponent(league)}`;
}

/** Liquidity signal for a row: {n, label} or null. Exchange rows carry `volume` (traded value), stash
 * rows `listings` (count) — never both, so they're reported as distinct labeled metrics. */
function liquidityOf(item) {
  if (typeof item.volume === 'number') return { n: item.volume, label: `Volume: ${trimNumber(item.volume)}` };
  if (typeof item.listings === 'number') return { n: item.listings, label: `Listings: ${item.listings}` };
  return null;
}

/** A tinted liquidity dot tiered relative to `max` (the loaded category's peak). '' when there's no
 * signal or no category-max context (mixed lists, where a relative tier would be meaningless). */
function liquidityDotHtml(item, max) {
  const liq = liquidityOf(item);
  if (!liq || !max || max <= 0) return '';
  const ratio = liq.n / max;
  const tier = ratio >= 0.5 ? 'high' : ratio >= 0.15 ? 'mid' : 'low';
  return `<span class="item-liquidity tier-${tier}" title="${escapeHtml(liq.label)}"></span>`;
}

/** The peak liquidity value across a list of items, for relative dot tiering (0 if none carry it). */
function liquidityMaxOf(items) {
  let max = 0;
  for (const it of items) {
    const liq = liquidityOf(it);
    if (liq && liq.n > max) max = liq.n;
  }
  return max;
}

function buildItemRow(item, category, query, rates, tag = '', liquidityMax = null) {
  const row = document.createElement('div');
  row.className = 'item-row';
  row.dataset.itemName = item.name;
  row.dataset.category = category;
  if (item.detailsId) row.dataset.detailsId = item.detailsId;

  const displayName = query ? highlightText(item.name, query) : escapeHtml(item.name);
  const displayValue = formatDisplayValue(item, rates);
  const changeClass = item.changePercent && (item.changePercent.startsWith('+') ? 'positive' : item.changePercent.startsWith('-') ? 'negative' : '');
  const sparkline = renderSparkline(item.trend);
  // Badge only rows that actually show a change — "0 days of history" next to a flat 0% is noise.
  const earlyPts = isEarlyData(item) && typeof item.changeValue === 'number' && item.changeValue !== 0 ? trendPoints(item) : -1;
  const earlyBadge = earlyPts >= 0
    ? `<span class="item-new-badge" title="${escapeHtml(`Change based on ${earlyPts} day${earlyPts === 1 ? '' : 's'} of history — league is new.`)}">new</span>`
    : '';
  const thin = isThinListing(item);
  const valueTitle = [altValuesText(item, rates), thin ? (liquidityOf(item) || {}).label : ''].filter(Boolean).join('\n');
  const isFavorite = favorites[currentGame].has(favoriteKey(category, item.name, itemVariant(item)));
  const existingAlert = findAlert(currentGame, category, item.name, itemVariant(item));
  const hasAlert = !!existingAlert && existingAlert.enabled !== false;

  // Fixed cell structure (each a grid cell, empty when the row lacks that datum) so the columns line
  // up across rows via subgrid — see .category-items/.item-row in styles.css. `.item-actions` is
  // pinned to the last track (far right); the base-type is a full-width second grid row.
  row.innerHTML = `
    <span class="item-name">${displayName}${variantTagHtml(item, query)}</span>
    <span class="item-trend">${sparkline}</span>
    <span class="item-price">${liquidityDotHtml(item, liquidityMax)}${displayValue ? `<span class="item-value${thin ? ' thin' : ''}"${valueTitle ? ` title="${escapeHtml(valueTitle)}"` : ''}>${escapeHtml(displayValue)}</span>` : ''}</span>
    <span class="item-change-cell">${item.changePercent ? `<span class="item-change ${changeClass}">${escapeHtml(item.changePercent)}</span>` : ''}${earlyBadge}${isFavorite ? favoriteDelta(category, item) : ''}</span>
    <span class="item-tag-cell">${tag ? `<span class="item-mechanic-tag">${escapeHtml(tag)}</span>` : ''}</span>
    <span class="item-actions">
      <button class="item-favorite ${isFavorite ? 'active' : ''}" title="Pin to favorites">${isFavorite ? '★' : '☆'}</button>
      <button class="item-alert ${hasAlert ? 'active' : ''}" title="Set a price alert">${bellIconHtml(hasAlert)}</button>
      <button class="item-copy" title="Copy item name">⧉</button>
      <button class="item-trade" title="Open on the official trade site">⇄</button>
    </span>
    ${item.description && item.description.baseType ? `<span class="item-basetype">${query ? highlightText(item.description.baseType, query) : escapeHtml(item.description.baseType)}</span>` : ''}
  `;

  row.addEventListener('click', () => openInPoeNinjaCategory(category, item.name, item.detailsId));

  const nameEl = row.querySelector('.item-name');
  nameEl.addEventListener('mouseenter', () => showItemTooltip(row, item.description, itemVariant(item)));
  nameEl.addEventListener('mouseleave', hideItemTooltip);

  row.querySelector('.item-copy').addEventListener('click', (e) => {
    e.stopPropagation();
    copyItemName(item.name, e.currentTarget);
  });

  row.querySelector('.item-trade').addEventListener('click', (e) => {
    e.stopPropagation();
    const url = tradeUrl(item);
    if (url) window.ninjaApi.openExternal(url);
  });

  row.querySelector('.item-favorite').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleFavorite(currentGame, category, item.name, itemVariant(item));
    suppressFavRefresh = true; // a pin/unpin re-render isn't "landing on" Search All
    try { renderForQuery(searchInput.value.trim().toLowerCase()); } finally { suppressFavRefresh = false; }
  });

  row.querySelector('.item-alert').addEventListener('click', (e) => {
    e.stopPropagation();
    promptAlert(currentGame, category, item);
  });

  return row;
}

// Collapse state persists across re-renders (query changes, show-more clicks, favorite toggles)
// instead of living in a closure that resets to `false` every time — otherwise collapsing one
// category and then interacting with a *different* one (e.g. clicking its "show more") silently
// re-expanded everything, since every render rebuilt every header with a fresh `collapsed = false`.
let categoryCollapsed = {};

// Global price-sort state, shared by every category — sorting "Omens" descending immediately
// shows every other category (e.g. "Soul Cores") as descending too, rather than each category
// remembering its own independent sort mode. In-memory only, not persisted (matches
// categoryCollapsed's lifetime above).
let globalSortMode = 'none'; // 'none' | 'desc' | 'asc'
const SORT_CYCLE = ['none', 'desc', 'asc'];

function nextSortMode(mode) {
  return SORT_CYCLE[(SORT_CYCLE.indexOf(mode || 'none') + 1) % SORT_CYCLE.length];
}

/** Sorts by numeric amount per the global sort mode. `getAmount` defaults to reading `.amount`
 * directly (plain items) but accepts an accessor so the same function also sorts the merged
 * {item, category} pairs a super category's flat list uses (see getSuperCategoryItems). Items
 * with no numeric value always sort last regardless of direction. Returns a new array — never
 * mutates the source. */
function sortByAmount(items, mode, getAmount = (x) => x.amount) {
  if (mode !== 'desc' && mode !== 'asc') return items;
  return [...items].sort((a, b) => {
    const av = getAmount(a);
    const bv = getAmount(b);
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    return mode === 'desc' ? bv - av : av - bv;
  });
}

/** Builds a collapsible category-header + items wrapper, shared by all three list surfaces
 * (search results, the fuzzy "Similar matches" fallback, and the favorites section) so their
 * collapse/refresh behavior can't drift apart between call sites. `collapseKey` is the
 * categoryCollapsed lookup key (real category slug, or a pseudo-key like "__favorites"/"__fuzzy"
 * for sections that aren't a real category). `extraHeaderHtml` is inserted between the name and
 * the count (used for the per-category refresh button + "updated X ago" label). */
function buildCollapsibleSection(collapseKey, title, count, extraHeaderHtml, populate) {
  const section = document.createElement('div');
  section.className = 'category-section';

  const header = document.createElement('div');
  header.className = 'category-header';
  header.innerHTML = `
    <span class="category-chevron">▼</span>
    <span class="category-name">${escapeHtml(title)}</span>
    ${extraHeaderHtml || ''}
    <span class="category-count">${count}</span>
  `;

  const itemsDiv = document.createElement('div');
  itemsDiv.className = 'category-items';

  if (categoryCollapsed[collapseKey]) {
    itemsDiv.classList.add('collapsed');
    header.querySelector('.category-chevron').classList.add('collapsed');
  }
  header.addEventListener('click', () => {
    categoryCollapsed[collapseKey] = !categoryCollapsed[collapseKey];
    itemsDiv.classList.toggle('collapsed', categoryCollapsed[collapseKey]);
    header.querySelector('.category-chevron').classList.toggle('collapsed', categoryCollapsed[collapseKey]);
  });

  populate(itemsDiv, header);

  section.appendChild(header);
  section.appendChild(itemsDiv);
  return section;
}

function refreshButtonHtml(category, labelOverride) {
  const label = labelOverride || formatCategoryName(category);
  return `<button class="category-refresh" title="Refresh ${escapeHtml(label)} now">⟳</button>`;
}

/** Sibling to wireRefreshButton for a super category's group refresh — refreshes every member
 * slug in one batched pass (refreshCategoriesNow) instead of one category. */
function wireGroupRefreshButton(header, slugs, groupKey, groupLabel) {
  const btn = header.querySelector('.category-refresh');
  if (!btn) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    refreshCategoriesNow(slugs, btn, groupKey, groupLabel);
  });
}

function sortButtonHtml() {
  const icon = globalSortMode === 'desc' ? '▼' : globalSortMode === 'asc' ? '▲' : '⇅';
  const label = globalSortMode === 'desc' ? 'Sorted highest first' : globalSortMode === 'asc' ? 'Sorted lowest first' : 'Sort by price';
  return `<button class="category-sort" title="${escapeHtml(label)} (applies to every category) — click to change">${icon}</button>`;
}

/** `onToggle` re-renders whatever's showing (e.g. renderResults(query)) after the sort mode
 * changes — the button itself only owns the state cycle, not the redraw. Sort mode is global, so
 * this affects every category's display, not just the one the click came from. */
function wireSortButton(header, onToggle) {
  const btn = header.querySelector('.category-sort');
  if (!btn) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    globalSortMode = nextSortMode(globalSortMode);
    onToggle();
  });
}

function wireRefreshButton(header, category) {
  const btn = header.querySelector('.category-refresh');
  if (!btn) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    refreshCategoryNow(category, btn);
  });
}

// ── DOM refs ────────────────────────────────

const btnPoe1        = document.getElementById('btn-poe1');
const btnPoe2        = document.getElementById('btn-poe2');
const activeText     = document.getElementById('active-game-text');
const leagueSelect   = document.getElementById('league-select');
const unitSelect     = document.getElementById('unit-select');
const searchInput    = document.getElementById('search-input');
const resultsContainer = document.getElementById('results-container');
const dataStatus     = document.getElementById('data-status');
const nextRefreshEl  = document.getElementById('next-refresh');
const btnRefresh     = document.getElementById('btn-refresh');
const btnSettings    = document.getElementById('btn-settings');
const categorySidebar = document.getElementById('category-sidebar');
const errorBanner    = document.getElementById('error-banner');
const errorMessageEl = document.getElementById('error-message');
const errorDismissBtn = document.getElementById('error-dismiss');

// ── Category Sidebar ────────────────────────
// Mirrors poe.ninja's own economy-page nav. Live-scraped (see lib/category-discovery.js via the
// get-live-categories IPC) rather than a hardcoded list — PoE leagues add/remove categories every
// few months. main.js handles caching/freshness (24h TTL) and falls back to a static list if
// poe.ninja is unreachable, so this call is cheap on every repeat after the first per league.

/** `reread` = the single re-read after a background full fetch completes: no skeleton flash, and on an
 * error / empty result the PREVIOUS list is kept (the initial load still falls back to []). */
async function loadLiveCategories(game, reread = false) {
  const league = currentLeague[game];
  if (!league) return;
  if (!reread && currentGame === game) categorySidebar.innerHTML = skeletonRows(7, 'skeleton-sidebar');
  try {
    const result = await window.ninjaApi.getLiveCategories(game, league);
    const list = result && Array.isArray(result.categories) ? result.categories : [];
    if (!reread || list.length > 0) liveCategories[game] = list;
    // League may have changed while the IPC was in flight — only trust `added` for the league it was read for.
    if (currentLeague[game] === league) {
      addedCategories[game] = result && Array.isArray(result.added) ? result.added : [];
      addedCategoriesLeague[game] = league;
    }
  } catch (err) {
    console.error(`loadLiveCategories(${game}) failed:`, err);
    if (!reread) liveCategories[game] = [];
  }
  if (currentGame === game) {
    renderCategorySidebar();
    syncNewCategoryNotice();
  }
}

// ── "poe.ninja added a category" notice ─────
// main.js diffs each discovery against a cumulative `seen` set and reports slugs it hasn't seen before
// as `added` ({slug, label, firstSeen}, kept 30 days). The sidebar tags them "new" for 7 days; an info
// banner (never lastFetchError) shows until dismissed, which is remembered per game+league.
const NEW_CATEGORY_TAG_MS = 7 * 24 * 60 * 60 * 1000;
let addedCategories = { poe1: [], poe2: [] };
let addedCategoriesLeague = { poe1: null, poe2: null };
let newCategoryNoticeActive = false;

function addedCategoriesFor(game) {
  const league = currentLeague[game];
  if (!league || addedCategoriesLeague[game] !== league) return [];
  const live = new Set((liveCategories[game] || []).map((c) => c.slug));
  return (addedCategories[game] || []).filter((a) => a && a.slug && live.has(a.slug));
}

function isNewCategory(game, slug) {
  return addedCategoriesFor(game).some((a) => a.slug === slug && Date.now() - a.firstSeen < NEW_CATEGORY_TAG_MS);
}

function acknowledgedCategoriesKey(game) { return `ninja_seen_categories_${game}_${currentLeague[game]}`; }

function loadAcknowledgedCategories(game) {
  try {
    const raw = JSON.parse(localStorage.getItem(acknowledgedCategoriesKey(game)));
    return new Set(Array.isArray(raw) ? raw : []);
  } catch { return new Set(); }
}

function unacknowledgedAddedCategories(game) {
  const ack = loadAcknowledgedCategories(game);
  return addedCategoriesFor(game).filter((a) => !ack.has(a.slug));
}

/** Banner text for the unacknowledged added categories; the variant notes ones fetched but empty (a
 * failed API-type guess leaves a category listed with no rows). */
function newCategoryNoticeText(game, pending) {
  const gameData = cachedData[game] || {};
  const labelOf = (a) => a.label || ((liveCategories[game] || []).find((c) => c.slug === a.slug) || {}).label || formatCategoryName(a.slug);
  const names = pending.map(labelOf);
  const emptyNames = pending
    .filter((a) => gameData[a.slug] && Array.isArray(gameData[a.slug].items) && gameData[a.slug].items.length === 0)
    .map(labelOf);
  let text = `poe.ninja added a new categor${names.length === 1 ? 'y' : 'ies'}: ${names.join(', ')}`;
  if (emptyNames.length > 0) {
    text += names.length === 1 ? ", but its prices couldn't be loaded yet" : `, but prices for ${emptyNames.join(', ')} couldn't be loaded yet`;
  }
  return text;
}

function showNewCategoryNotice(game, pending) {
  if (game !== currentGame) return;
  errorBanner.classList.add('info');
  errorMessageEl.textContent = newCategoryNoticeText(game, pending);
  errorBanner.style.display = 'flex';
  newCategoryNoticeActive = true;
}

/** Raise/refresh/retract the new-category notice without disturbing a real error, the empty-league
 * notice (both outrank it) or a transient rate-limit notice. */
function syncNewCategoryNotice() {
  const pending = unacknowledgedAddedCategories(currentGame);
  if (pending.length === 0) {
    if (newCategoryNoticeActive) dismissError();
    return;
  }
  if (lastFetchError[currentGame] || newLeagueNoticeActive) return;
  if (errorBanner.style.display === 'flex' && !newCategoryNoticeActive) return;
  showNewCategoryNotice(currentGame, pending);
}

/** The user dismissed the notice — remember it so it doesn't come back for these categories. */
function acknowledgeNewCategories() {
  if (!newCategoryNoticeActive) return;
  const ack = loadAcknowledgedCategories(currentGame);
  for (const a of unacknowledgedAddedCategories(currentGame)) ack.add(a.slug);
  localStorage.setItem(acknowledgedCategoriesKey(currentGame), JSON.stringify([...ack]));
}

function buildSidebarItemRow(cat, gameData) {
  const entry = gameData[cat.slug];
  const count = entry && Array.isArray(entry.items) ? entry.items.length : null;
  const label = cat.label || formatCategoryName(cat.slug);
  const needsRefresh = count === null || count === 0;

  const row = document.createElement('div');
  row.className = `sidebar-item ${categoryScope === cat.slug ? 'active' : ''} ${count === null ? 'unloaded' : ''}`;
  row.innerHTML = `
    <span class="sidebar-item-label">${escapeHtml(label)}</span>
    ${isNewCategory(currentGame, cat.slug) ? '<span class="sidebar-new-tag" title="poe.ninja added this category recently">new</span>' : ''}
    <span class="sidebar-item-count">${count === null ? '' : count}</span>
    ${needsRefresh ? refreshButtonHtml(cat.slug) : ''}
  `;
  row.addEventListener('click', () => selectSidebarCategory(cat.slug));
  // A clickable <div>, so it needs an explicit tab stop + Enter/Space activation to actually be
  // keyboard-reachable — the .sidebar-item:focus-visible ring above is otherwise dead CSS (no
  // native focusability to fire on). role="button" is skipped when a real <button> is nested
  // inside (the refresh icon) to avoid invalid button-in-button ARIA nesting.
  row.tabIndex = 0;
  if (!needsRefresh) row.setAttribute('role', 'button');
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      selectSidebarCategory(cat.slug);
    }
  });
  if (needsRefresh) wireRefreshButton(row, cat.slug);
  return row;
}

function buildSuperCategoryGroup(superCat, memberCats, gameData) {
  const scope = SUPER_SCOPE_PREFIX + superCat.key;
  const group = document.createElement('div');
  group.className = 'sidebar-supercategory-group';

  const header = document.createElement('div');
  header.className = `sidebar-supercategory-header ${categoryScope === scope ? 'active' : ''}`;
  header.innerHTML = `
    <span class="sidebar-item-label">${escapeHtml(superCat.label)}</span>
    ${refreshButtonHtml(superCat.key, superCat.label)}
  `;
  header.addEventListener('click', () => selectSuperCategory(superCat.key));
  wireGroupRefreshButton(header, memberCats.map((c) => c.slug), superCat.key, superCat.label);
  group.appendChild(header);

  for (const cat of memberCats) group.appendChild(buildSidebarItemRow(cat, gameData));
  return group;
}

/** "Search All" renders first (standalone, no nested member list — every category is already
 * visible further down), then every other super-category group, then every ungrouped category
 * last — so the sidebar reads as "the broad views, then the individual categories" instead of an
 * arbitrary mix. */
function renderCategorySidebar() {
  const gameData = cachedData[currentGame] || {};
  const cats = liveCategories[currentGame] || [];
  categorySidebar.innerHTML = '';

  if (cats.length === 0) {
    categorySidebar.innerHTML = skeletonRows(7, 'skeleton-sidebar');
    return;
  }

  const ungrouped = [];
  const groups = []; // [{ superCat, memberCats }], in first-appearance order
  const seenSuperKeys = new Set();

  for (const cat of cats) {
    // 'search-all' is deliberately excluded here — its catch-all match() would otherwise resolve
    // before any other super category's match() got a chance, swallowing every category into it.
    const superCat = SUPER_CATEGORIES.find(
      (sc) => sc.key !== 'search-all' && sc.key !== 'top-movers' && superCategoryAppliesToGame(sc, currentGame) && sc.match(cat.slug)
    );
    if (superCat) {
      if (seenSuperKeys.has(superCat.key)) continue; // already queued with the group below
      seenSuperKeys.add(superCat.key);
      groups.push({ superCat, memberCats: cats.filter((c) => superCat.match(c.slug)) });
      continue;
    }
    ungrouped.push(cat);
  }

  // Mechanic Rewards — standalone entry (like Search All, not a category-matching super category),
  // shown for whichever game has a mechanic map (POE1 and POE2 both do). Rendered first, above every
  // category/super-category, so it leads the sidebar.
  if (mechanicMap && Object.keys(mechanicMap).length > 0) categorySidebar.appendChild(buildMechanicsSidebarEntry());
  const searchAll = SUPER_CATEGORIES.find((sc) => sc.key === 'search-all');
  categorySidebar.appendChild(buildSuperCategoryGroup(searchAll, [], gameData));
  categorySidebar.appendChild(buildMoversSidebarEntry());
  for (const { superCat, memberCats } of groups) categorySidebar.appendChild(buildSuperCategoryGroup(superCat, memberCats, gameData));
  for (const cat of ungrouped) categorySidebar.appendChild(buildSidebarItemRow(cat, gameData));
}

/** Standalone "Top Gainers/Losers" sidebar entry — header-only box like Search All, no ⟳ (it has no
 * categories of its own; the favorites it shows are refreshed on click via selectSuperCategory). */
function buildMoversSidebarEntry() {
  const group = document.createElement('div');
  group.className = 'sidebar-supercategory-group';
  const header = document.createElement('div');
  header.className = `sidebar-supercategory-header ${categoryScope === TOP_MOVERS_SCOPE ? 'active' : ''}`;
  header.innerHTML = `<span class="sidebar-item-label">${escapeHtml(SUPER_CATEGORIES.find((sc) => sc.key === 'top-movers').label)}</span>`;
  header.addEventListener('click', () => selectSuperCategory('top-movers'));
  group.appendChild(header);
  return group;
}

/** Standalone "⚔ Mechanic Rewards" sidebar entry (shown per game — see renderCategorySidebar's
 * non-empty-map gate), styled like a super-category header but routing to the multi-select Mechanics
 * view instead of a merged category list. */
function buildMechanicsSidebarEntry() {
  // Wrapped in a `.sidebar-supercategory-group` (the inset + border + rounded box) so it renders the
  // same width and style as the other super-category entries (Search All, All Gems, …), mirroring the
  // header-only box buildSuperCategoryGroup(searchAll, [], …) produces. No refresh (⟳) button — unlike
  // the fetchable super-categories, this view has no category data to refresh.
  const group = document.createElement('div');
  group.className = 'sidebar-supercategory-group';
  const header = document.createElement('div');
  header.className = `sidebar-supercategory-header ${categoryScope === MECHANICS_SCOPE ? 'active' : ''}`;
  header.innerHTML = `<span class="sidebar-item-label">⚔ Mechanic Rewards</span>`;
  header.addEventListener('click', selectMechanicsScope);
  group.appendChild(header);
  return group;
}

/** Enter the Mechanic Rewards view (or, if it's already active, toggle back to Search All — the
 * same click-to-deselect convention every super category uses). */
function selectMechanicsScope() {
  if (categoryScope === MECHANICS_SCOPE) {
    categoryScope = SEARCH_ALL_SCOPE;
    searchInput.value = '';
    searchInput.placeholder = placeholderForScope(categoryScope);
    renderCategorySidebar();
    renderForQuery('');
    return;
  }
  categoryScope = MECHANICS_SCOPE;
  searchInput.value = '';
  searchInput.placeholder = placeholderForScope(categoryScope);
  renderCategorySidebar();
  // Map may not have arrived yet on a fast first click — load then (re-)render.
  ensureMechanicMap().then(() => {
    if (categoryScope === MECHANICS_SCOPE) renderMechanicsView('');
  });
  renderMechanicsView('');
}

/** Clicking the "All Uniques"-style group header selects the merged super-category view
 * (renderResults handles the '__super:' scope specially). Deliberately does NOT auto-fetch
 * uncached member categories the way selectSidebarCategory does for a single category — that's
 * what the group's own refresh icon is for; a plain click shouldn't surprise-trigger fetching
 * every member category at once. Deselecting (clicking the already-active one) falls back to
 * Search All — except clicking Search All itself, which always (re-)shows its full merged list
 * rather than toggling: it's the fallback scope, so "already active" doesn't mean "already
 * showing its list" the way it does for every other super category — passively landing on Search
 * All (init/game-switch/deselect) shows the Favorites/Recent overview instead (see renderForQuery),
 * so this click is the only way to actually reach the full list without typing a search. */
function selectSuperCategory(key) {
  const scope = SUPER_SCOPE_PREFIX + key;
  if (categoryScope === scope && key !== 'search-all' && key !== 'top-movers') {
    categoryScope = SEARCH_ALL_SCOPE;
  } else {
    categoryScope = scope;
  }
  searchInput.value = '';
  searchInput.placeholder = placeholderForScope(categoryScope);
  renderCategorySidebar();
  renderResults('');
  if (key === 'search-all' || key === 'top-movers') refreshFavoriteCategories(currentGame);
}

/** Clicking a sidebar category immediately shows its full item list (like poe.ninja's own nav),
 * fetching it first if it hasn't been loaded yet. Clicking the already-active category again
 * falls back to Search All rather than a bare "nothing selected" state. */
async function selectSidebarCategory(slug) {
  if (categoryScope === slug) {
    categoryScope = SEARCH_ALL_SCOPE;
    searchInput.value = '';
    searchInput.placeholder = placeholderForScope(categoryScope);
    renderCategorySidebar();
    renderForQuery('');
    return;
  }

  categoryScope = slug;
  searchInput.value = '';
  const label = (liveCategories[currentGame].find((c) => c.slug === slug) || {}).label || formatCategoryName(slug);
  searchInput.placeholder = placeholderForScope(categoryScope);
  renderCategorySidebar();

  const game = currentGame;
  const gameData = cachedData[game] || {};
  const entry = gameData[slug];
  if (!entry || !Array.isArray(entry.items) || entry.items.length === 0) {
    const league = currentLeague[game];
    if (league) {
      dataStatus.textContent = `Fetching ${label}…`;
      try {
        await window.ninjaApi.fetchCategory(game, league, slug);
        await reloadCache(game); // refreshes the sidebar's item count internally when game is on screen
      } catch (err) {
        console.error(`selectSidebarCategory fetch ${slug} failed:`, err);
      }
    }
  }

  if (currentGame === game) renderResults('');
}

// ── Init ────────────────────────────────────

(async () => {
  // Restore last game from localStorage
  const savedGame = localStorage.getItem('ninja_game');
  if (savedGame) currentGame = savedGame;

  const savedInterval = parseInt(localStorage.getItem('ninja_refresh_ms'), 10);
  if (!isNaN(savedInterval) && savedInterval > 0) refreshIntervalMs = savedInterval;

  const savedZoom = parseFloat(localStorage.getItem('ninja_zoom_factor'));
  if (!isNaN(savedZoom) && ZOOM_OPTIONS.includes(savedZoom)) applyZoomFactor(savedZoom);

  // setTheme() also calls applyThemeColors(currentGame) here (currentGame is already resolved
  // above) — redundant with the full applyGameSwitch() call later in this init, but cheap and
  // keeps this one validation rule (THEME_KEYS.has(...)) in one place instead of duplicated.
  setTheme(localStorage.getItem('ninja_theme'));
  applyDensity();
  applyColumns();

  const savedUnit = localStorage.getItem('ninja_display_unit');
  if (savedUnit && ['Auto', 'Chaos', 'Divine', 'Exalted'].includes(savedUnit)) displayUnit = savedUnit;
  if (unitSelect) unitSelect.value = displayUnit;

  migrateRecentSearches();
  renderRecentSearchesBar();
  favorites.poe1 = loadFavorites('poe1');
  favorites.poe2 = loadFavorites('poe2');
  favBaselines.poe1 = loadFavBaselines('poe1');
  favBaselines.poe2 = loadFavBaselines('poe2');
  alerts.poe1 = loadAlerts('poe1');
  alerts.poe2 = loadAlerts('poe2');
  loadRefreshHistory();
  // Mechanic Rewards: load shared view prefs + both games' maps (current game first so refs point right).
  loadMechanicViewPrefs();
  await ensureMechanicMap(currentGame);
  ensureMechanicMap(currentGame === 'poe2' ? 'poe1' : 'poe2').catch((err) => console.error('preload mechanic map failed:', err));
  notificationsEnabled = localStorage.getItem('ninja_notifications_enabled') !== 'false';

  const savedActiveLeagues = loadActiveLeaguesRaw();
  if (savedActiveLeagues !== null) {
    activeLeagues = savedActiveLeagues;
    activeLeaguesInitialized = true;
  }
  // else: left uninitialized — applyDefaultActiveLeagues() sets it once detectLeagues() below
  // resolves POE2's league list (defaults to POE2 · Runes of Aldur SC).

  // Hotkey defaults OFF — auto-enabling a global shortcut without the user opting in could
  // silently steal a keybind another app already uses. Await + reconcile: registration can fail
  // (another app already holds it), and localStorage must reflect what actually happened, not
  // just what was requested — otherwise Settings can show "enabled" for a hotkey that isn't.
  const hotkeyEnabled = localStorage.getItem('ninja_hotkey_enabled') === 'true';
  if (hotkeyEnabled) {
    const actuallyEnabled = await window.ninjaApi.setHotkeyEnabled(true);
    if (!actuallyEnabled) localStorage.setItem('ninja_hotkey_enabled', 'false');
  }

  applyGameSwitch(currentGame);
  updateWindowTitle();

  // Best-effort initial league guess from localStorage — cache is scoped per game+league, so we
  // need a league to load before any network call. detectLeagues() below validates/corrects this
  // against the live league list and reloads cachedData again if it turns out to be stale.
  currentLeague.poe1 = localStorage.getItem('ninja_league_poe1') || '';
  currentLeague.poe2 = localStorage.getItem('ninja_league_poe2') || '';
  await reloadCache('poe1');
  await reloadCache('poe2');

  renderForQuery(searchInput.value.trim().toLowerCase());
  renderCategorySidebar();

  // Load the category sidebar for both games (best-effort against the guessed league; corrected
  // below if detectLeagues resolves a different one) and detect leagues / start background
  // fetches. None of this blocks the initial paint above.
  loadLiveCategories('poe1').catch((err) => console.error('loadLiveCategories(poe1) error:', err));
  loadLiveCategories('poe2').catch((err) => console.error('loadLiveCategories(poe2) error:', err));
  detectLeagues()
    .then(() => refreshFavoriteCategories(currentGame)) // once at app start (explicit entry point)
    .then(() => primeActiveLeagues())
    .catch(err => console.error('detectLeagues error:', err))
    // Armed only now, so a refresh that came due while the app was closed (fires immediately) runs
    // against the detected leagues and after the empty-cache priming, not racing them.
    .finally(() => startRefreshTimer());

  window.ninjaApi.onFetchProgress(async (data) => {
    try {
      dataStatus.textContent = `${data.gameKey}: ${formatCategoryName(data.category)} (${data.current}/${data.total}) — ${data.status}`;

      // Reload cache for whichever league is CURRENTLY selected — a background fetch event may
      // be for a league the user has since switched away from (it writes to its own league-scoped
      // file and doesn't affect what should be displayed now).
      const freshCache = await reloadCache(data.gameKey);
      checkAlerts(data.gameKey, freshCache);

      // A completed full fetch for this league (current === total marks its last category) is the
      // authoritative "done" signal. Clear the in-flight flag NOW rather than waiting for the
      // caller's finally, which runs a tick later — after startFetch's invoke resolves, which the
      // final progress event always beats. Without this, showOverview would keep painting skeletons
      // for an all-empty league (fetching still true) until some later render happened to run. A
      // run that reached its last category didn't hard-fail, so any stale load error is cleared too.
      // Scope to the league actually being viewed (a game can track a second league in the
      // background): otherwise a second same-game league completing would null out a real, unretried
      // error still showing for the on-screen league, resurrecting the masked-error skeleton bug.
      if (data.current === data.total && currentLeague[data.gameKey] === data.leagueSlug) {
        fetching[data.gameKey] = false;
        lastFetchError[data.gameKey] = null;
      }

      // Re-render if currently viewing this game (after the flag flip above, so the terminal state
      // — real data or the new-league empty-state — paints instead of a lagging skeleton).
      if (currentGame === data.gameKey) {
        renderForQuery(searchInput.value.trim().toLowerCase());
      }

      // On the last category of the on-screen league's fetch, raise or retract the "new league — no
      // economy yet" notice, so the user reads an empty view as a fresh-league state, not a stuck
      // loader. Gated on the viewed league so a background fetch for a switched-away league is quiet.
      if (data.current === data.total && currentGame === data.gameKey && currentLeague[data.gameKey] === data.leagueSlug) {
        if (leagueHasNoEconomyData(freshCache, data.gameKey)) showNewLeagueNotice(data.gameKey);
        else clearNewLeagueNotice();
      }

      // Once per completed full fetch (not per progress tick): the fetch run itself may have refreshed
      // the live category list (a stale discovery is re-scraped at its start), so re-read it — keeping
      // the previous list on error — to surface newly added categories without an app restart.
      if (data.current === data.total && currentGame === data.gameKey && currentLeague[data.gameKey] === data.leagueSlug) {
        loadLiveCategories(data.gameKey, true).catch((err) => console.error('loadLiveCategories re-read error:', err));
      }
    } catch (err) {
      console.error('Fetch progress handler error:', err);
    }
  });

  updateStatus();
  showRefreshCountdownPreview(); // the timer itself is armed once league detection settles (above)
  searchInput.focus();

  if (window.ninjaApi.onUpdateDownloaded) {
    window.ninjaApi.onUpdateDownloaded(showUpdateToast);
  }
  if (window.ninjaApi.onUpdateAvailable) {
    window.ninjaApi.onUpdateAvailable(showUpdateAvailableToast);
  }
  if (window.ninjaApi.onShowAbout) {
    window.ninjaApi.onShowAbout(showAboutModal);
  }
  // First launch after an update: show the notes saved when it downloaded, exactly once.
  if (window.ninjaApi.getWhatsNew) {
    window.ninjaApi.getWhatsNew().then((pending) => {
      if (pending && pending.notes) showWhatsNewModal({ version: pending.version, notes: pending.notes, startup: true });
    }).catch((err) => console.error('getWhatsNew failed:', err));
  }
})();

/** A packaged build's autoUpdater downloads silently in the background; this is the only UI
 * surface telling the user an update is ready — without it, "restart to apply" would never happen
 * until the next natural app relaunch. `payload` ({version, notes}) is optional: a bare event from an
 * older main process still gets the plain Restart toast. */
function showUpdateToast(payload) {
  const info = payload && typeof payload === 'object' ? payload : {};
  const existing = document.querySelector('.update-toast');
  if (existing) existing.remove(); // "ready" supersedes a macOS "available" toast
  const toast = document.createElement('div');
  toast.className = 'update-toast';
  const label = document.createElement('span');
  label.textContent = info.version ? `Update v${info.version} ready` : 'Update downloaded — restart to apply';
  toast.appendChild(label);
  if (info.notes) {
    const whatsNew = document.createElement('button');
    whatsNew.className = 'update-toast-link';
    whatsNew.textContent = "What's new";
    whatsNew.addEventListener('click', () => showWhatsNewModal({ version: info.version, notes: info.notes, restart: true }));
    toast.appendChild(whatsNew);
  }
  const restart = document.createElement('button');
  restart.textContent = 'Restart';
  restart.addEventListener('click', () => window.ninjaApi.restartToUpdate());
  toast.appendChild(restart);
  document.body.appendChild(toast);
}

/** macOS (unsigned, no auto-install): an update exists — show its notes and a Download button that
 * opens the GitHub releases page in the system browser. */
function showUpdateAvailableToast(payload) {
  const info = payload && typeof payload === 'object' ? payload : {};
  if (document.querySelector('.update-toast')) return;
  const toast = document.createElement('div');
  toast.className = 'update-toast';
  const label = document.createElement('span');
  label.textContent = info.version ? `Update v${info.version} available` : 'Update available';
  toast.appendChild(label);
  if (info.notes) {
    const whatsNew = document.createElement('button');
    whatsNew.className = 'update-toast-link';
    whatsNew.textContent = "What's new";
    whatsNew.addEventListener('click', () => showWhatsNewModal({ version: info.version, notes: info.notes, url: info.url }));
    toast.appendChild(whatsNew);
  }
  if (info.url) {
    const download = document.createElement('button');
    download.textContent = 'Download';
    download.addEventListener('click', () => window.ninjaApi.openExternal(info.url));
    toast.appendChild(download);
  }
  document.body.appendChild(toast);
}

/** Appends `text` to `el`, turning **bold** segments into <strong> elements. Text only (textContent),
 * never innerHTML; any leftover unpaired ** is dropped. */
function appendInlineBold(el, text) {
  text.split(/\*\*(.+?)\*\*/).forEach((part, i) => {
    const clean = i % 2 ? part : part.replace(/\*\*/g, '');
    if (!clean) return;
    if (i % 2) {
      const strong = document.createElement('strong');
      strong.textContent = clean;
      el.appendChild(strong);
    } else {
      el.appendChild(document.createTextNode(clean));
    }
  });
}

/** Builds DOM from main.js's normalized notes lines: "# " version heading, "## " section heading,
 * "- " bullet, else paragraph. */
function renderReleaseNotes(container, notes, titleVersion) {
  let list = null;
  let lines = String(notes).split('\n');
  // A single version heading that just repeats the modal title is noise — drop it.
  const versionHeads = lines.filter((l) => /^# /.test(l.trim()));
  if (versionHeads.length === 1 && titleVersion && versionHeads[0].trim().replace(/^# v?/, '') === String(titleVersion).replace(/^v/, '')) {
    lines = lines.filter((l) => l !== versionHeads[0]);
  }
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { list = null; continue; }
    let el;
    if (/^# /.test(line)) { el = document.createElement('h3'); el.className = 'whatsnew-version'; appendInlineBold(el, line.slice(2)); list = null; }
    else if (/^## /.test(line)) { el = document.createElement('h4'); el.className = 'whatsnew-section'; appendInlineBold(el, line.slice(3)); list = null; }
    else if (/^- /.test(line)) {
      if (!list) { list = document.createElement('ul'); list.className = 'whatsnew-list'; container.appendChild(list); }
      const li = document.createElement('li');
      appendInlineBold(li, line.slice(2));
      list.appendChild(li);
      continue;
    } else { el = document.createElement('p'); appendInlineBold(el, line); list = null; }
    container.appendChild(el);
  }
}

/** "What's new" modal (About-modal pattern). The notes come from a remote release body, so they go in
 * with textContent ONLY — never innerHTML. opts: {version, notes, restart?, url?, startup?}. */
function showWhatsNewModal(opts) {
  if (document.querySelector('.whatsnew-overlay')) return;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay whatsnew-overlay';
  const box = document.createElement('div');
  box.className = 'modal-box whatsnew-box';
  const title = document.createElement('p');
  title.className = 'whatsnew-title';
  title.textContent = opts.startup
    ? `What's new in v${opts.version}`
    : opts.version ? `What's new in v${opts.version}` : "What's new";
  const body = document.createElement('div');
  body.className = 'whatsnew-notes';
  renderReleaseNotes(body, opts.notes || 'Bug fixes and improvements.', opts.version);
  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  box.append(title, body, actions);
  overlay.appendChild(box);

  const onKey = (e) => {
    if (e.key === 'Escape') finish();
  };
  const finish = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const addButton = (text, cls, handler) => {
    const btn = document.createElement('button');
    btn.textContent = text;
    if (cls) btn.className = cls;
    btn.addEventListener('click', handler);
    actions.appendChild(btn);
  };
  if (opts.url) addButton('Download', 'modal-ok', () => window.ninjaApi.openExternal(opts.url));
  if (opts.restart) addButton('Restart', 'modal-ok', () => window.ninjaApi.restartToUpdate());
  addButton('Close', opts.url || opts.restart ? '' : 'modal-ok', finish);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) finish();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
}

/** Route to the right view for the current query — the single source of truth for what
 * "empty" (overview, or the active sidebar category's full list), "too short to search" and
 * "search" mean, used from every entry point. */
function renderForQuery(q) {
  if (q.length === 0) {
    // Search All is the fallback scope, but with an empty query it still shows the Favorites/
    // Recent Searches overview like before — the merged all-items list only appears once you
    // actually search or select a real category/other super category.
    if (categoryScope && categoryScope !== SEARCH_ALL_SCOPE) renderResults('');
    else showOverview();
  } else if (q.length < 2) {
    clearResults();
  } else {
    renderResults(q);
  }
}

// ── Game Switcher ───────────────────────────

btnPoe1.addEventListener('click', () => switchGame('poe1'));
btnPoe2.addEventListener('click', () => switchGame('poe2'));

function switchGame(game) {
  currentGame = game;
  settingsOpen = false;
  alertsViewOpen = false;
  localStorage.setItem('ninja_game', game);
  applyGameSwitch(game);
  renderRecentSearchesBar();
  pointMechanicRefs(); // Mechanic Rewards refs follow the active game (POE1/POE2 have different maps)
  renderRateTicker();
  updateWindowTitle();
  updateStatus();
  // Re-showing a leftover query in the new game isn't a search typed there — don't record it in this
  // game's (per-game) recent searches.
  suppressRecentPush = true;
  try { renderForQuery(searchInput.value.trim().toLowerCase()); } finally { suppressRecentPush = false; }
  refreshFavoriteCategories(game); // explicit entry point (see showOverview's note)
  reevaluateBanner();  // the banner is app-wide but league-specific — re-sync it to the new game
  if (liveCategories[game].length === 0) loadLiveCategories(game).catch((err) => console.error('loadLiveCategories error:', err));
  else renderCategorySidebar();
  // Guard a fast switch before the preload finished: ensure this game's map, then refresh the sidebar
  // so the ⚔ Mechanic Rewards entry appears/updates for the new game.
  ensureMechanicMap(game)
    .then(() => { if (currentGame === game) renderCategorySidebar(); })
    .catch((err) => console.error('ensureMechanicMap on switch failed:', err));
}

/** Sets --accent/--glow and the tab-divider's colors for the given game, reading them straight
 * off the active theme's CSS custom properties (styles.css's :root[data-theme="..."] blocks) —
 * the only place these colors are defined. Split out from applyGameSwitch so a pure theme change
 * (setTheme) doesn't also pay for rebuilding the league dropdown/tabs/placeholder below. */
function applyThemeColors(game) {
  const style = getComputedStyle(document.documentElement);
  const accent = style.getPropertyValue(game === 'poe1' ? '--poe1-accent' : '--poe2-accent').trim();
  const glow = style.getPropertyValue(game === 'poe1' ? '--poe1-glow' : '--poe2-glow').trim();
  const dividerGlow = style.getPropertyValue(game === 'poe1' ? '--poe1-divider-glow' : '--poe2-divider-glow').trim();

  document.documentElement.style.setProperty('--accent', accent);
  document.documentElement.style.setProperty('--glow', glow);

  const divider = document.querySelector('.tab-divider');
  if (divider) {
    divider.style.background = accent;
    divider.style.boxShadow = `0 0 6px ${dividerGlow}`;
  }
}

function applyGameSwitch(game) {
  // Tabs — also manage aria-current for accessibility (P0)
  btnPoe1.classList.toggle('active', game === 'poe1');
  btnPoe1.setAttribute('aria-current', game === 'poe1' ? 'page' : 'false');
  btnPoe2.classList.toggle('active', game === 'poe2');
  btnPoe2.setAttribute('aria-current', game === 'poe2' ? 'page' : 'false');

  // Active label — always visible, zero ambiguity
  const label = game === 'poe1' ? 'POE 1' : 'POE 2';
  activeText.textContent = `Current: ${label}`;

  applyThemeColors(game);

  // League selector dropdown
  updateLeagueSelector(game);

  // Falls back to Search All rather than a bare "nothing selected" state — covers both call sites
  // (a genuine game switch and the initial startup render) in one place.
  categoryScope = SEARCH_ALL_SCOPE;
  searchInput.placeholder = placeholderForScope(categoryScope);
}

function updateWindowTitle() {
  const label = currentGame === 'poe1' ? 'POE 1' : 'POE 2';
  const league = detectedLeagues[currentGame].find((l) => l.slug === currentLeague[currentGame]);
  document.title = `ninja-quick — ${label}${league ? ' · ' + league.displayName : ''}`;
}

// ── League Selector ───────────────────────

function updateLeagueSelector(game) {
  const leagues = detectedLeagues[game];
  const current = currentLeague[game] || (leagues.length > 0 ? leagues[0].slug : '');

  leagueSelect.innerHTML = '';
  if (leagues.length === 0) {
    const opt = document.createElement('option');
    opt.textContent = 'Detecting…';
    leagueSelect.appendChild(opt);
    return;
  }

  const matchExists = leagues.some((l) => l.slug === current);
  for (const league of leagues) {
    const opt = document.createElement('option');
    opt.value = league.slug;
    opt.textContent = league.displayName;
    if (league.slug === current) opt.selected = true;
    leagueSelect.appendChild(opt);
  }

  // No option actually matched `current` (e.g. a stale/rotated-out league slug) — correct both
  // the dropdown and currentLeague to the first available league. Checking leagueSelect.value
  // here would NOT work: an unselected <select> defaults its own .value to the first option
  // regardless, so that check is always truthy even when nothing really matched.
  if (!matchExists) {
    currentLeague[game] = leagues[0].slug;
    leagueSelect.value = leagues[0].slug;
  }
}

if (unitSelect) {
  unitSelect.addEventListener('change', () => {
    displayUnit = unitSelect.value;
    localStorage.setItem('ninja_display_unit', displayUnit);
    renderForQuery(searchInput.value.trim().toLowerCase());
  });
}

leagueSelect.addEventListener('change', async () => {
  const selected = leagueSelect.value;
  if (selected === 'Detecting…') return;

  currentLeague[currentGame] = selected;
  localStorage.setItem(`ninja_league_${currentGame}`, selected);
  updateWindowTitle();

  const game = currentGame;

  // Load whatever's already cached for the newly selected league right away (may be empty, may
  // already hold data from a previous session) instead of continuing to show the old league's
  // data while the new league's fetch is in flight.
  await reloadCache(game);
  if (currentGame === game) {
    renderForQuery(searchInput.value.trim().toLowerCase());
    reevaluateBanner();  // drop the previous league's notice/error; re-raise for this one if apt
  }
  loadLiveCategories(game).catch((err) => console.error('loadLiveCategories error:', err));

  fetching[game] = true;
  dataStatus.textContent = `Fetching ${game.toUpperCase()} (${selected})…`;
  try {
    await window.ninjaApi.startFetch(game, selected, favoriteCategorySlugs(game));
  } finally {
    fetching[game] = false;
    if (currentGame === game) updateStatus();
  }
});

// ── Search ──────────────────────────────────

let searchDebounceTimer;

// Clear (✕) button + search-history dropdown (P2/P3) — both anchored inside .search-input-wrap,
// created once here (not per-render) since neither ever needs to be torn down.
const searchInputWrap = document.querySelector('.search-input-wrap');

const searchClearBtn = document.createElement('button');
searchClearBtn.type = 'button';
searchClearBtn.className = 'search-clear-btn';
searchClearBtn.title = 'Clear search';
searchClearBtn.setAttribute('aria-label', 'Clear search');
searchClearBtn.textContent = '✕';
searchClearBtn.style.display = 'none';
searchClearBtn.addEventListener('click', () => {
  searchInput.value = '';
  searchInput.focus();
  updateSearchClearButton();
  hideSearchHistoryDropdown();
  settingsOpen = false;
  alertsViewOpen = false;
  if (categoryScope && categoryScope !== SEARCH_ALL_SCOPE) renderResults('');
  else showOverview();
});
searchInputWrap.appendChild(searchClearBtn);

/** Shown only once the input actually has content — called defensively from renderResults/
 * showOverview/clearResults too, since several flows set searchInput.value directly (clicking a
 * category, a recent-search chip, etc.) without going through the 'input' event this also hooks. */
function updateSearchClearButton() {
  searchClearBtn.style.display = searchInput.value.length > 0 ? 'flex' : 'none';
}

const searchHistoryDropdown = document.createElement('div');
searchHistoryDropdown.className = 'search-history-dropdown';
searchHistoryDropdown.style.display = 'none';
searchHistoryDropdown.setAttribute('role', 'listbox');
searchHistoryDropdown.setAttribute('aria-label', 'Recent searches matching your query');
searchInputWrap.appendChild(searchHistoryDropdown);

function hideSearchHistoryDropdown() {
  searchHistoryDropdown.style.display = 'none';
  searchHistoryDropdown.innerHTML = '';
}

/** Recent-search chips filtered by prefix, shown while the field has focus AND content — a
 * typeahead-style presentation of the same getRecentSearches()/pushRecentSearch() data that
 * already backs the "Recent:" chip row on the overview (showOverview), which stays for the
 * empty-query case this dropdown doesn't cover. */
function updateSearchHistoryDropdown() {
  const q = searchInput.value.trim().toLowerCase();
  if (!q || document.activeElement !== searchInput) {
    hideSearchHistoryDropdown();
    return;
  }
  const matches = getRecentSearches(currentGame).filter((r) => r.toLowerCase().startsWith(q) && r.toLowerCase() !== q);
  if (matches.length === 0) {
    hideSearchHistoryDropdown();
    return;
  }
  searchHistoryDropdown.innerHTML = '';
  for (const match of matches) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'search-history-item';
    item.setAttribute('role', 'option');
    item.textContent = match;
    // mousedown (not click) — click fires after the input's blur, which would already have
    // hidden this dropdown (removing the button from the DOM) before a click handler ran.
    item.addEventListener('mousedown', (e) => {
      e.preventDefault();
      searchInput.value = match;
      hideSearchHistoryDropdown();
      updateSearchClearButton();
      pushRecentSearch(currentGame, match);
      renderForQuery(match.toLowerCase());
    });
    searchHistoryDropdown.appendChild(item);
  }
  searchHistoryDropdown.style.display = 'block';
}

searchInput.addEventListener('input', () => {
  clearTimeout(searchDebounceTimer);
  settingsOpen = false; // typing implies the user wants to search, not configure
  alertsViewOpen = false;
  const q = searchInput.value.trim().toLowerCase();
  updateSearchClearButton();
  updateSearchHistoryDropdown();

  if (q.length === 0) {
    if (categoryScope && categoryScope !== SEARCH_ALL_SCOPE) renderResults('');
    else showOverview();
    return;
  }

  if (q.length < 2) {
    clearResults();
    return;
  }

  searchDebounceTimer = setTimeout(() => {
    renderResults(q);
  }, 300);
});

searchInput.addEventListener('focus', updateSearchHistoryDropdown);
searchInput.addEventListener('blur', hideSearchHistoryDropdown);
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideSearchHistoryDropdown();
});

// Keyboard navigation in results
searchInput.addEventListener('keydown', (e) => {
  if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return;

  // Exclude rows inside a collapsed category — they're display:none, so focusing/opening one
  // would select something the user can't see. Rows with no `.category-items` ancestor at all
  // (the plain category-summary rows in the overview) are unaffected by collapse and stay included.
  const rows = Array.from(resultsContainer.querySelectorAll('.item-row')).filter((r) => {
    const wrapper = r.closest('.category-items');
    return !wrapper || !wrapper.classList.contains('collapsed');
  });
  if (!rows.length) return;

  e.preventDefault();

  // Find currently focused row
  const focused = document.querySelector('.item-row.focused');
  let idx = rows.indexOf(focused);

  if (e.key === 'ArrowDown') {
    idx = Math.min(idx + 1, rows.length - 1);
  } else if (e.key === 'ArrowUp') {
    idx = Math.max(idx - 1, 0);
  } else if (e.key === 'Enter' && focused) {
    const itemName = focused.dataset.itemName;
    const category = focused.dataset.category || 'currency';
    openInPoeNinjaCategory(category, itemName, focused.dataset.detailsId);
    return;
  }

  // Apply focus class
  rows.forEach((r) => r.classList.remove('focused'));
  if (idx >= 0 && idx < rows.length) {
    rows[idx].classList.add('focused');
    rows[idx].scrollIntoView({ block: 'nearest' });
  }
});

function openInPoeNinjaCategory(category, itemName, detailsId) {
  // League detection may not have completed yet — building the URL with an empty league
  // segment produces a broken `…/economy//currency` link, so bail out instead.
  const league = currentLeague[currentGame];
  if (!league) return;

  // A row carrying poe.ninja's per-variant slug opens that exact item page; others fall back to ?name=.
  const url = detailsId
    ? `https://poe.ninja/${currentGame}/economy/${league}/${category}/${encodeURIComponent(detailsId)}`
    : `https://poe.ninja/${currentGame}/economy/${league}/${category}?name=${encodeURIComponent(itemName)}`;
  window.ninjaApi.openExternal(url);
}

// ── Global search-focus shortcut (P0) ───────
// "/" (only when not already typing into an input/select/textarea) or Ctrl/Cmd+K jumps to the
// search box from anywhere and selects its current text, so a follow-up query overwrites it
// immediately — the same convention as GitHub/Slack/most search-first apps.
document.addEventListener('keydown', (e) => {
  const isCtrlK = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k';
  const isSlash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey;
  if (!isCtrlK && !isSlash) return;

  // Never steal focus away from an open modal (showPromptModal/showConfirmModal/showAboutModal) —
  // it visually covers the search bar, so jumping focus there would silently break typing into
  // the modal's own input without any visible cue that focus moved.
  if (document.querySelector('.modal-overlay')) return;

  const active = document.activeElement;
  const isTypingElsewhere = active && active !== searchInput &&
    (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable);
  // "/" is a literal character in text fields (and the modal prompt input) — only steal it when
  // the user isn't already typing somewhere else. Ctrl/Cmd+K has no such conflict, so it always fires.
  if (isSlash && isTypingElsewhere) return;

  e.preventDefault();
  searchInput.focus();
  searchInput.select();
});

// ── Render Results ──────────────────────────

// Large categories (unique armours can be 800+ rows) are capped to keep the DOM light; a
// "show N more" row raises the limit for just that category. Reset whenever the query changes so
// a fresh search doesn't inherit a previous search's expanded limits. Keyboard Up/Down navigation
// needs no changes for this — it already just operates over whatever `.item-row`s exist in the DOM.
const RENDER_CAP = 150;
let categoryRenderLimit = {};
let lastRenderedQuery = null;

/** Appends a "Show N more…" row to itemsDiv if `total` exceeds `limit`, re-rendering via
 * `onExpand` when clicked. Shared by every capped list (search-result categories, favorites). */
function appendShowMoreIfNeeded(itemsDiv, limitKey, total, limit, onExpand) {
  if (total <= limit) return;
  const remaining = total - limit;
  const showMoreRow = document.createElement('button');
  showMoreRow.className = 'show-more-row';
  showMoreRow.textContent = `Show ${Math.min(remaining, RENDER_CAP)} more…`;
  showMoreRow.addEventListener('click', () => {
    categoryRenderLimit[limitKey] = limit + RENDER_CAP;
    onExpand();
  });
  itemsDiv.appendChild(showMoreRow);
}

/** How many categories the checked mechanics depend on are still unloaded/empty — drives the
 * "ranking may change" banner, since unique-* categories land late in the ~1h POE2 refresh. */
function pendingMechanicCategories(gameData) {
  const needed = new Set();
  for (const key of checkedMechanics) {
    const mech = mechanicMap[key];
    if (!mech) continue;
    for (const spec of mech.consumables || []) if (spec.category) needed.add(spec.category); // `match` specs have no fixed slug
    // A mechanic with boss uniques depends on the unique-* categories those live in.
    if ((mech.sources || []).some((s) => (s.uniques || []).length > 0)) {
      for (const [category, entry] of categoryEntries(gameData)) {
        if (category.startsWith('unique-') && entry && Array.isArray(entry.items) && entry.items.length > 0) needed.delete(category);
      }
    }
  }
  let pending = 0;
  for (const cat of needed) {
    const entry = gameData[cat];
    if (!entry || !Array.isArray(entry.items) || entry.items.length === 0) pending++;
  }
  // unique-* dependency: count them as pending until at least one unique category has loaded.
  const anyUniqueLoaded = categoryEntries(gameData).some(
    ([c, e]) => c.startsWith('unique-') && e && Array.isArray(e.items) && e.items.length > 0
  );
  const anyMechNeedsUniques = [...checkedMechanics].some(
    (k) => mechanicMap[k] && (mechanicMap[k].sources || []).some((s) => (s.uniques || []).length > 0)
  );
  if (anyMechNeedsUniques && !anyUniqueLoaded) pending++;
  return pending;
}

// POE2 endgame map mechanics are gated by Precursor Tablets slotted into Atlas towers, and
// poe.ninja exposes them as the `precursor-tablets` category — so the tablets on the market are a
// live signal for *which* map mechanics are actually in the game this league. This maps a tablet's
// base type to the matching mechanic key in data/mechanic-drops.json. Overseer/Irradiated tablets
// are generic wildcards (map bosses / +area level), not a farmable mechanic, so they're unmapped.
// POE1 has no tablets; this is POE2-only. Used purely to *annotate + flag gaps* (not to build the
// list) — the hand-verified mechanic map stays the source of truth. See AGENTS.md "Mechanic Rewards".
const POE2_TABLET_MECHANICS = {
  'Breach Tablet': 'breach',
  'Ritual Tablet': 'ritual',
  'Delirium Tablet': 'delirium',
  'Abyss Tablet': 'abyss',
  'Expedition Tablet': 'expedition',
  'Temple Tablet': 'vaal',
};
const POE2_TABLET_WILDCARDS = new Set(['Overseer Tablet', 'Irradiated Tablet']);

/**
 * Derive which map mechanics are "included" this league from the cached `precursor-tablets` rows.
 * Returns null when there's no tablet data cached yet (POE1, or POE2 before that category is
 * fetched) so callers can skip the annotation gracefully. `includedKeys` are mechanic keys a tablet
 * confirms are live; `unknownTablets` are tablet base types with no mapping and not a known wildcard
 * (a mechanic GGG may have added that the map doesn't cover yet).
 */
function detectTabletMechanics(gameData) {
  const cat = gameData['precursor-tablets'];
  if (!cat || !Array.isArray(cat.items) || cat.items.length === 0) return null;
  const seenTypes = new Set(cat.items.map((i) => i.name));
  const includedKeys = new Set();
  const unknownTablets = [];
  for (const type of seenTypes) {
    if (POE2_TABLET_MECHANICS[type]) includedKeys.add(POE2_TABLET_MECHANICS[type]);
    else if (!POE2_TABLET_WILDCARDS.has(type)) unknownTablets.push(type);
  }
  return { includedKeys, unknownTablets };
}

/** "Waiting for poe.ninja to list: …" row for a mechanic whose `expected` items aren't on the market yet. */
function buildWaitingNote(mech, key, withLabel = true) {
  const row = document.createElement('div');
  row.className = 'mechanics-waiting'; // full-width spanning row (not a grid item-row)
  row.textContent = `${withLabel ? `${mech.label || key}: ` : ''}Waiting for poe.ninja to list: ${mech.expected.join('; ')}`;
  return row;
}

/** The Mechanic Rewards panel: mechanic checkboxes (+ Select All/None + Mechanic Consumables
 * toggle), then either the aggregated consumables list or the mechanics ranked by top-drop value. */
function renderMechanicsView(query) {
  resultsContainer.innerHTML = '';
  if (query) pushRecentSearch(currentGame, query);

  const gameData = cachedData[currentGame] || {};
  const rates = effectiveRates(gameData);
  const keys = Object.keys(mechanicMap);
  const tablets = detectTabletMechanics(gameData); // null unless POE2 precursor-tablets are cached

  if (keys.length === 0) {
    resultsContainer.innerHTML = `<div class="empty-state"><p>No mechanic data available for ${currentGame.toUpperCase()}.</p></div>`;
    return;
  }

  // ── Controls: Select All / None, Mechanic Consumables toggle, heuristic note ──
  const controls = document.createElement('div');
  controls.className = 'mechanics-controls';

  const selectAll = document.createElement('button');
  selectAll.className = 'mechanics-btn';
  selectAll.textContent = 'Select all';
  selectAll.addEventListener('click', () => {
    checkedMechanics = new Set(keys);
    saveCheckedMechanics();
    renderMechanicsView(query);
  });

  const selectNone = document.createElement('button');
  selectNone.className = 'mechanics-btn';
  selectNone.textContent = 'Select none';
  selectNone.addEventListener('click', () => {
    checkedMechanics = new Set();
    saveCheckedMechanics();
    renderMechanicsView(query);
  });

  // Value-sort button — one shared direction applied to the item rows in every mechanic (and the
  // merged list); the mechanic sections themselves stay ordered by top-drop value. View-local
  // (mechanicSortMode), not the app-wide globalSortMode, so it defaults to highest-first here.
  const sortBtn = document.createElement('button');
  sortBtn.className = 'mechanics-btn';
  sortBtn.textContent = mechanicSortMode === 'desc' ? 'Value ▼' : mechanicSortMode === 'asc' ? 'Value ▲' : 'Sort by value';
  sortBtn.title = 'Sort every mechanic by value (click to change direction)';
  sortBtn.addEventListener('click', () => {
    mechanicSortMode = nextSortMode(mechanicSortMode);
    localStorage.setItem('ninja_mechanic_sort', mechanicSortMode);
    renderMechanicsView(query);
  });

  const mergeToggle = document.createElement('label');
  mergeToggle.className = 'mechanics-consumables-toggle';
  const mergeCb = document.createElement('input');
  mergeCb.type = 'checkbox';
  mergeCb.checked = mechanicMergeMode;
  mergeCb.addEventListener('change', () => {
    mechanicMergeMode = mergeCb.checked;
    localStorage.setItem('ninja_mechanic_merge', String(mechanicMergeMode));
    renderMechanicsView(query);
  });
  mergeToggle.appendChild(mergeCb);
  mergeToggle.append(' Merge into one list');

  const consumablesToggle = document.createElement('label');
  consumablesToggle.className = 'mechanics-consumables-toggle';
  const consumablesCb = document.createElement('input');
  consumablesCb.type = 'checkbox';
  consumablesCb.checked = mechanicConsumablesMode;
  consumablesCb.addEventListener('change', () => {
    mechanicConsumablesMode = consumablesCb.checked;
    localStorage.setItem('ninja_mechanic_consumables', String(mechanicConsumablesMode));
    renderMechanicsView(query);
  });
  consumablesToggle.appendChild(consumablesCb);
  consumablesToggle.append(' Consumables only');

  controls.appendChild(selectAll);
  controls.appendChild(selectNone);
  controls.appendChild(sortBtn);
  controls.appendChild(mergeToggle);
  controls.appendChild(consumablesToggle);
  resultsContainer.appendChild(controls);

  const note = document.createElement('div');
  note.className = 'mechanics-note';
  note.textContent = mechanicMergeMode
    ? 'One list, sorted by value (market price, not a drop-rate estimate).'
    : 'Mechanics ranked by top single-drop value (market price, not a drop-rate estimate).';
  resultsContainer.appendChild(note);

  // ── Mechanic checkboxes (multi-select) ──
  const checks = document.createElement('div');
  checks.className = 'mechanics-checklist';
  for (const key of keys) {
    const mech = mechanicMap[key];
    const label = document.createElement('label');
    label.className = 'mechanics-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checkedMechanics.has(key);
    cb.addEventListener('change', () => {
      if (cb.checked) checkedMechanics.add(key);
      else checkedMechanics.delete(key);
      saveCheckedMechanics();
      renderMechanicsView(query);
    });
    label.appendChild(cb);
    label.append(` ${mech.label || key}`);
    // Flag mechanics a precursor tablet confirms are live in maps this league (see detectTabletMechanics).
    if (tablets && tablets.includedKeys.has(key)) {
      const badge = document.createElement('span');
      badge.className = 'mechanics-tablet-badge';
      badge.textContent = '🪧 in maps';
      badge.title = 'A precursor tablet for this mechanic is on the market this league';
      label.appendChild(badge);
    }
    checks.appendChild(label);
  }
  resultsContainer.appendChild(checks);

  // ── Tablet-gap banner: a tablet is on the market for a mechanic the map data doesn't cover. This
  // is the "figure out which mechanics are included" check — it auto-catches a mechanic GGG added
  // (or one we forgot to seed, like Vaal was) rather than silently omitting it. ──
  if (tablets) {
    const missingEntries = [...tablets.includedKeys].filter((k) => !mechanicMap[k]);
    const gaps = [
      ...missingEntries.map((k) => `${k} (tablet present, no mechanic entry)`),
      ...tablets.unknownTablets.map((t) => `${t} (unmapped tablet)`),
    ];
    if (gaps.length > 0) {
      const banner = document.createElement('div');
      banner.className = 'mechanics-banner mechanics-tablet-gap';
      banner.textContent = `Precursor tablets found with no matching mechanic: ${gaps.join(', ')} — data/mechanic-drops.json may need updating.`;
      resultsContainer.appendChild(banner);
    }
  }

  // ── Partial-cache banner ──
  const pending = pendingMechanicCategories(gameData);
  if (pending > 0) {
    const banner = document.createElement('div');
    banner.className = 'mechanics-banner';
    banner.textContent = `${pending} categor${pending === 1 ? 'y' : 'ies'} still loading — ranking may change.`;
    resultsContainer.appendChild(banner);
  }

  const activeKeys = keys.filter((k) => checkedMechanics.has(k));
  if (activeKeys.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `<p>No mechanics selected — check one above, or click “Select all”.</p>`;
    resultsContainer.appendChild(empty);
    updateStatus();
    return;
  }

  const includeUniques = !mechanicConsumablesMode; // "Consumables only" drops the boss uniques
  const byValue = (p) => normalizedAmount(p.item, rates);

  // ── Merged mode: one value-sorted list across every checked mechanic, each row mechanic-tagged ──
  if (mechanicMergeMode) {
    const merged = [];
    for (const key of activeKeys) {
      const mech = mechanicMap[key];
      const mechLabel = mech.label || key;
      for (const c of resolveConsumables(mech, gameData, query)) merged.push({ ...c, mechLabel: c.auto ? `${mechLabel} · auto-matched` : mechLabel });
      // Unpriced/missing uniques are omitted here — they'd have no value to sort by; they stay
      // visible in the by-mechanic view. Only priced `found` uniques join the merged list.
      if (includeUniques) for (const source of mech.sources || []) {
        for (const f of resolveSourceUniques(source, gameData, query).found) merged.push({ ...f, mechLabel });
      }
    }
    for (const key of activeKeys) {
      const mech = mechanicMap[key];
      if (mechanicIsWaiting(mech, gameData)) resultsContainer.appendChild(buildWaitingNote(mech, key));
    }
    const sorted = sortByAmount(merged, mechanicSortMode, byValue);
    const limitKey = '__mechanic_merged';
    const limit = categoryRenderLimit[limitKey] || RENDER_CAP;
    const title = includeUniques ? 'All Mechanic Drops' : 'All Mechanic Consumables';
    const section = buildCollapsibleSection(limitKey, title, sorted.length, '', (itemsDiv) => {
      sorted.slice(0, limit).forEach(({ item, category, mechLabel }) =>
        itemsDiv.appendChild(buildItemRow(item, category, query, rates, mechLabel))
      );
      appendShowMoreIfNeeded(itemsDiv, limitKey, sorted.length, limit, () => renderMechanicsView(query));
    });
    resultsContainer.appendChild(section);
    dataStatus.textContent = `${sorted.length} drops across ${activeKeys.length} mechanics`;
    return;
  }

  // ── By-mechanic mode: sections still ordered by top-drop value; item rows sorted per the view sort ──
  const ranked = activeKeys
    .map((key) => ({ key, mech: mechanicMap[key], waiting: mechanicIsWaiting(mechanicMap[key], gameData), ...mechanicTopDrop(mechanicMap[key], gameData, rates) }))
    // A mechanic still waiting on poe.ninja ranks after everything else, including unpriced ones.
    .sort((a, b) => (b.waiting ? -2 : b.value ?? -1) - (a.waiting ? -2 : a.value ?? -1));

  for (const { key, mech, top, waiting } of ranked) {
    const topLabel = waiting ? 'waiting for poe.ninja' : top ? `${escapeHtml(top.item.name)} · ${escapeHtml(formatDisplayValue(top.item, rates))}` : 'no priced drop yet';
    const section = buildCollapsibleSection(
      `__mech_${key}`,
      mech.label || key, // escaped inside buildCollapsibleSection
      // "drop groups" = consumable categories + boss/encounter sources, so a consumables-only
      // mechanic (Essence) doesn't misleadingly badge as 0.
      (mech.consumables ? mech.consumables.length : 0) + (mech.sources ? mech.sources.length : 0),
      `<span class="mechanics-top">top: ${topLabel}</span>`,
      (itemsDiv) => {
        // Consumables sub-list
        const consumables = resolveConsumables(mech, gameData, query);
        if (waiting) itemsDiv.appendChild(buildWaitingNote(mech, key, false));
        if (consumables.length > 0) {
          const subHeader = document.createElement('div');
          subHeader.className = 'mechanics-subheader';
          subHeader.textContent = 'Consumables';
          itemsDiv.appendChild(subHeader);
          sortByAmount(consumables, mechanicSortMode, byValue).forEach(({ item, category, auto }) =>
            itemsDiv.appendChild(buildItemRow(item, category, query, rates, auto ? 'auto-matched' : ''))
          );
        }
        // Boss/encounter source sections (hidden by the "Consumables only" content filter)
        if (includeUniques) for (const source of mech.sources || []) {
          const subHeader = document.createElement('div');
          subHeader.className = 'mechanics-subheader';
          subHeader.innerHTML = `<span class="mechanics-kind kind-${source.kind}">${escapeHtml(KIND_LABEL[source.kind] || source.kind)}</span> ${escapeHtml(source.name)}`;
          itemsDiv.appendChild(subHeader);
          const { found, missing } = resolveSourceUniques(source, gameData, query);
          sortByAmount(found, mechanicSortMode, byValue).forEach(({ item, category }) =>
            itemsDiv.appendChild(buildItemRow(item, category, query, rates))
          );
          for (const name of missing) {
            const row = document.createElement('div');
            row.className = 'mechanics-missing'; // full-width spanning row (not a grid item-row)
            row.innerHTML = `<span class="item-name">${escapeHtml(name)}</span><span class="item-value">—</span>`;
            itemsDiv.appendChild(row);
          }
        }
      }
    );
    resultsContainer.appendChild(section);
  }

  dataStatus.textContent = `${ranked.length} mechanics ranked by top drop value`;
}

function renderResults(query) {
  updateSearchClearButton();
  hideSearchHistoryDropdown();
  // The Mechanic Rewards view is a distinct multi-select mode — every render path (search debounce,
  // empty-query branch, sidebar select) funnels through renderResults, so intercepting here is the
  // single chokepoint that keeps it showing while its scope is active.
  if (categoryScope === MECHANICS_SCOPE) {
    renderMechanicsView(query);
    return;
  }
  resultsContainer.innerHTML = '';
  // renderResults('') is also (ab)used to show a sidebar category's full listing (empty query
  // trivially matches every item) — that's not a "search" a user typed, so don't pollute recent
  // search history with a blank entry.
  if (query) pushRecentSearch(currentGame, query);

  if (query !== lastRenderedQuery) {
    categoryRenderLimit = {};
    lastRenderedQuery = query;
  }

  const gameData = cachedData[currentGame] || {};
  const rates = effectiveRates(gameData);
  const allCategories = categoryEntries(gameData);
  const superCat = superCategoryForScope(categoryScope);
  if (superCat && superCat.key === 'top-movers') {
    renderTopMoversView(query, gameData, rates);
    return;
  }
  const categories = superCat
    ? allCategories.filter(([cat]) => superCat.match(cat))
    : categoryScope
      ? allCategories.filter(([cat]) => cat === categoryScope)
      : allCategories;
  let totalMatches = 0;
  let thinHidden = 0; // rows dropped by the "Hide thinly-listed" toggle (browse lists only)
  let favMatchCount = 0; // favorites shown above Search All's merged list (don't count toward "no results")

  if (superCat) {
    // One merged, flat list across every member category (per your choice) — same
    // cross-category-flattening pattern getFavoriteItems/'__favorites' already uses, just sourced
    // from getSuperCategoryItems instead of the favorites set.
    if (superCat.key === 'search-all') {
      searchAllView = 'list';
      const favSection = buildFavoritesSection(query, () => renderResults(query));
      if (favSection) {
        resultsContainer.appendChild(favSection);
        favMatchCount = favSection.dataset.count ? Number(favSection.dataset.count) : 0;
      }
    }
    let mergedAll = getSuperCategoryItems(superCat, query);
    if (!query && hideThinEnabled()) {
      const kept = mergedAll.filter((p) => !isThinListing(p.item));
      thinHidden += mergedAll.length - kept.length;
      mergedAll = kept;
    }
    const merged = sortByAmount(mergedAll, globalSortMode, (pair) => normalizedAmount(pair.item, rates));
    totalMatches = merged.length;
    const limitKey = SUPER_SCOPE_PREFIX + superCat.key;
    const limit = categoryRenderLimit[limitKey] || RENDER_CAP;
    const memberSlugs = categories.map(([cat]) => cat);

    const section = buildCollapsibleSection(
      limitKey,
      superCat.label,
      merged.length,
      `${refreshButtonHtml(superCat.key, superCat.label)}${sortButtonHtml()}`,
      (itemsDiv, header) => {
        wireGroupRefreshButton(header, memberSlugs, superCat.key, superCat.label);
        wireSortButton(header, () => renderResults(query));
        merged.slice(0, limit).forEach(({ item, category }) => {
          itemsDiv.appendChild(buildItemRow(item, category, query, rates));
        });
        appendShowMoreIfNeeded(itemsDiv, limitKey, merged.length, limit, () => renderResults(query));
      }
    );
    resultsContainer.appendChild(section);
  } else {
    for (const [category, entry] of categories) {
      const items = entry && Array.isArray(entry.items) ? entry.items : [];
      if (items.length === 0) continue;

      let matches = items.filter((item) => itemMatches(item, query));
      if (matches.length === 0) continue;

      if (!query && hideThinEnabled()) {
        const kept = matches.filter((it) => !isThinListing(it));
        thinHidden += matches.length - kept.length;
        matches = kept;
        if (matches.length === 0) continue;
      }
      matches = sortByAmount(matches, globalSortMode, (it) => normalizedAmount(it, rates));
      totalMatches += matches.length;

      const limit = categoryRenderLimit[category] || RENDER_CAP;
      const section = buildCollapsibleSection(
        category,
        formatCategoryName(category),
        matches.length,
        `<span class="category-updated">${escapeHtml(formatAgo(entry.fetchedAt))}</span>${refreshButtonHtml(category)}${sortButtonHtml()}`,
        (itemsDiv, header) => {
          wireRefreshButton(header, category);
          wireSortButton(header, () => renderResults(query));
          const liqMax = liquidityMaxOf(matches); // relative liquidity-dot tiering within this category
          matches.slice(0, limit).forEach((item) => {
            itemsDiv.appendChild(buildItemRow(item, category, query, rates, '', liqMax));
          });
          appendShowMoreIfNeeded(itemsDiv, category, matches.length, limit, () => renderResults(query));
        }
      );
      resultsContainer.appendChild(section);
    }
  }

  const thinNote = thinHiddenNote(thinHidden);
  if (thinNote) resultsContainer.appendChild(thinNote);

  if (totalMatches === 0 && favMatchCount === 0) {
    // Exact substring search found nothing — fall back to fuzzy matching (typo tolerance) rather
    // than immediately declaring "no results". Deliberately narrow: this is the ONLY place Fuse
    // is used, so the fast exact-match path above (and its highlighting) is untouched.
    const fuzzyMatches = fuzzySearchAcrossCategories(categories, query);
    if (fuzzyMatches.length > 0) {
      const section = buildCollapsibleSection('__fuzzy', 'Similar matches', fuzzyMatches.length, '', (itemsDiv) => {
        fuzzyMatches.forEach(({ item, category }) => {
          itemsDiv.appendChild(buildItemRow(item, category, '', rates));
        });
      });
      resultsContainer.appendChild(section);
      dataStatus.textContent = `No exact match for "${query}" — showing ${fuzzyMatches.length} similar results`;
      return;
    }
    resultsContainer.innerHTML = `<div class="no-results">No results for "${escapeHtml(query)}" in ${currentGame.toUpperCase()}</div>`;
  }

  dataStatus.textContent = superCat
    ? `${totalMatches} matches in ${superCat.label}`
    : categoryScope
      ? `${totalMatches} matches in ${formatCategoryName(categoryScope)}`
      : `${totalMatches} matches across ${allCategories.length} categories`;
}

btnSettings.addEventListener('click', () => {
  settingsOpen = !settingsOpen;
  alertsViewOpen = false; // always lands on the main settings panel, never mid-way into a sub-view
  if (settingsOpen) renderSettings();
  else renderForQuery(searchInput.value.trim().toLowerCase());
});

// ── Settings reset actions ──────────────────
// Each disables (not deletes, for alerts) or restores-to-default one area; resetAll runs all of
// them plus the two things none of the individual actions own (theme, last-viewed game/league).

function resetPriceAlerts() {
  for (const game of ['poe1', 'poe2']) {
    for (const alert of alerts[game]) alert.enabled = false;
    saveAlerts(game);
  }
}

async function clearCacheAction() {
  await window.ninjaApi.clearCache(); // throws if the delete failed — let the caller surface it
  cachedData = { poe1: {}, poe2: {} };
  await reloadCache(currentGame);
  // Deliberately not awaited — refilling every active league's every category over the network
  // can take a long time (same background-fetch pacing the rest of the app uses); block only on
  // the fast local clear+reload above so the reset UI itself doesn't hang waiting on it.
  primeActiveLeagues().catch((err) => console.error('primeActiveLeagues after clearCache failed:', err));
}

// Central registry for "Reset other settings" — add a new persisted setting's reset-to-default
// logic here so it can't be forgotten later; resetOtherSettings just iterates this list instead
// of hand-listing every setting inline (which is exactly how the zoom-factor row nearly slipped
// through when it was added).
const RESETTABLE_SETTINGS = [
  () => {
    refreshIntervalMs = 12 * 60 * 60 * 1000;
    localStorage.removeItem('ninja_refresh_ms');
    startRefreshTimer();
  },
  () => {
    applyZoomFactor(1);
    localStorage.removeItem('ninja_zoom_factor');
  },
  () => {
    displayUnit = 'Auto';
    localStorage.removeItem('ninja_display_unit');
    if (unitSelect) unitSelect.value = displayUnit;
  },
  () => {
    activeLeagues = [];
    activeLeaguesInitialized = false;
    localStorage.removeItem('ninja_active_leagues');
    applyDefaultActiveLeagues(detectedLeagues.poe2);
  },
  () => {
    window.ninjaApi.setHotkeyEnabled(false);
    localStorage.removeItem('ninja_hotkey_enabled');
  },
  () => {
    notificationsEnabled = true;
    localStorage.removeItem('ninja_notifications_enabled');
  },
  () => {
    favorites.poe1 = new Set();
    favorites.poe2 = new Set();
    localStorage.removeItem('ninja_favorites_poe1');
    localStorage.removeItem('ninja_favorites_poe2');
  },
  () => clearRecentSearches(),
  () => { localStorage.removeItem('ninja_density'); applyDensity(); },
  () => { localStorage.removeItem('ninja_hide_thin'); },
  () => { localStorage.removeItem('ninja_columns'); applyColumns(); },
  () => { localStorage.removeItem('ninja_recent_bar_poe1'); localStorage.removeItem('ninja_recent_bar_poe2'); renderRecentSearchesBar(); },
  () => { refreshHistory = {}; localStorage.removeItem('ninja_refresh_history'); },
];

/** `prime: false` skips the post-reset active-league refetch — used by resetAllSettings, which
 * runs clearCacheAction right after this and does its own single prime pass once the cache is
 * actually empty. Priming here too would race an in-flight fetch's cache write against that
 * delete (confirmed via code review: this exact sequence was the trigger). */
function resetOtherSettings({ prime = true } = {}) {
  for (const apply of RESETTABLE_SETTINGS) apply();
  if (prime) primeActiveLeagues().catch((err) => console.error('primeActiveLeagues failed:', err));
}

async function resetAllSettings() {
  resetPriceAlerts();
  resetOtherSettings({ prime: false });
  await clearCacheAction();
  setTheme('ledger');
  localStorage.removeItem('ninja_game');
  localStorage.removeItem('ninja_league_poe1');
  localStorage.removeItem('ninja_league_poe2');
}

function renderSettings() {
  resultsContainer.innerHTML = '';

  const box = document.createElement('div');
  box.className = 'settings-panel';

  const title = document.createElement('div');
  title.className = 'settings-title';
  title.innerHTML = `<span>Settings</span><button class="settings-close" title="Close">✕</button>`;
  title.querySelector('.settings-close').addEventListener('click', () => {
    settingsOpen = false;
    alertsViewOpen = false;
    renderForQuery(searchInput.value.trim().toLowerCase());
  });
  box.appendChild(title);

  // Refresh interval
  const intervalRow = document.createElement('label');
  intervalRow.className = 'settings-row';
  const intervalSelect = document.createElement('select');
  intervalSelect.className = 'league-select';
  for (const opt of REFRESH_INTERVAL_OPTIONS) {
    const el = document.createElement('option');
    el.value = opt.ms;
    el.textContent = opt.label;
    if (opt.ms === refreshIntervalMs) el.selected = true;
    intervalSelect.appendChild(el);
  }
  intervalSelect.addEventListener('change', () => {
    refreshIntervalMs = parseInt(intervalSelect.value, 10);
    localStorage.setItem('ninja_refresh_ms', String(refreshIntervalMs));
    startRefreshTimer();
  });
  intervalRow.innerHTML = `<span>Background refresh interval</span>`;
  intervalRow.appendChild(intervalSelect);
  box.appendChild(intervalRow);

  // UI scale — true page zoom (text + layout + icons together), not just a font-size bump
  const zoomRow = document.createElement('label');
  zoomRow.className = 'settings-row';
  const zoomSelect = document.createElement('select');
  zoomSelect.className = 'league-select';
  for (const factor of ZOOM_OPTIONS) {
    const el = document.createElement('option');
    el.value = factor;
    el.textContent = `${Math.round(factor * 100)}%`;
    if (factor === zoomFactor) el.selected = true;
    zoomSelect.appendChild(el);
  }
  zoomSelect.addEventListener('change', () => {
    const factor = parseFloat(zoomSelect.value);
    applyZoomFactor(factor);
    localStorage.setItem('ninja_zoom_factor', String(factor));
  });
  zoomRow.innerHTML = `<span>UI scale</span>`;
  zoomRow.appendChild(zoomSelect);
  box.appendChild(zoomRow);

  // Theme — visual preview grid (see THEMES and styles.css's :root[data-theme="..."] blocks)
  const themeSection = document.createElement('div');
  themeSection.className = 'settings-row';
  themeSection.style.justifyContent = 'flex-start';
  themeSection.style.paddingBottom = '14px';

  const themeHeading = document.createElement('span');
  themeHeading.style.marginBottom = '8px';
  themeHeading.textContent = 'Theme';
  themeSection.appendChild(themeHeading);

  const themeGrid = document.createElement('div');
  themeGrid.className = 'theme-preview-grid';

  // Each theme's palette — the critical colors that define its look. These values are mirrored
  // from styles.css blocks; they power miniature swatch previews so users can tell themes apart
  // without trying each one (Hotdog Stand is the obvious offender, but Dark Mode vs Xboxen both
  // have dark backgrounds and you need to see the accent to tell them apart).
  const themePalettes = {
    ledger:     { bg: '#14100c', text: '#ede1c8', accent: '#d2643b' },
    classic:    { bg: '#1a1d24', text: '#ffffff', accent: '#22c55e' },
    hotdogstand:{ bg: '#ff0000', text: '#ffffff', accent: '#ffff00' },
    darkmode:   { bg: '#121212', text: '#e8e8e8', accent: '#58a6ff' },
    xboxentreesixty: { bg: '#313630', text: '#ffffff', accent: '#a8e01f' },
    theduke:    { bg: '#060806', text: '#eafbe6', accent: '#39ff14' },
    funstation256:  { bg: '#04122e', text: '#ffffff', accent: '#4aa8ff' },
    oldfruit:   { bg: '#d9d9dc', text: '#1c1c1e', accent: '#2f5f8f' },
    kalandra:   { bg: '#0a0a0f', text: '#e0dff0', accent: '#7b61ff' },
  };

  for (const theme of THEMES) {
    const palette = themePalettes[theme.key];
    if (!palette) continue;

    // Miniature preview card — bg + text color on the "body", an accent-colored bar at top simulating a sidebar/header,
    // and a tiny dot representing the accent. Selected themes get a glow border highlight.
    const isSelected = theme.key === currentTheme;
    const card = document.createElement('button');
    card.className = 'theme-preview-card' + (isSelected ? ' selected' : '');
    card.title = theme.label;

    card.innerHTML = `
      <div class="theme-preview-swatch" style="background:${palette.bg};color:${palette.text}">
        <span class="theme-preview-accent"></span>
        <span class="theme-preview-dots">
          <span class="dot-bg" style="background:${palette.bg};border:1px solid ${palette.accent}"></span>
          <span class="dot-text" style="background:${palette.text}"></span>
          <span class="dot-accent" style="background:${palette.accent}"></span>
        </span>
      </div>
      <span class="theme-preview-label">${escapeHtml(theme.label)}</span>
    `;

    card.addEventListener('click', () => setTheme(theme.key));
    themeGrid.appendChild(card);
  }

  themeSection.appendChild(themeGrid);
  box.appendChild(themeSection);

  // Active leagues — which game+league combos the interval above actually refreshes. Listed for
  // both games regardless of currentGame, since "active" is independent of what's on screen.
  const activeLeaguesSection = document.createElement('div');
  activeLeaguesSection.className = 'settings-row settings-row-column';
  activeLeaguesSection.innerHTML = `<span>Active leagues (kept updated in the background)</span>`;
  for (const game of ['poe2', 'poe1']) {
    for (const league of detectedLeagues[game]) {
      const row = document.createElement('label');
      row.className = 'settings-subrow';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = isLeagueActive(game, league.slug);
      checkbox.addEventListener('change', () => {
        setLeagueActive(game, league.slug, checkbox.checked);
        if (checkbox.checked) primeActiveLeagues().catch((err) => console.error('primeActiveLeagues failed:', err));
      });
      row.appendChild(checkbox);
      row.append(` ${game.toUpperCase()} · ${league.displayName}`);
      activeLeaguesSection.appendChild(row);
    }
  }
  box.appendChild(activeLeaguesSection);

  // Global hotkey toggle
  const hotkeyRow = document.createElement('label');
  hotkeyRow.className = 'settings-row';
  const hotkeyCheckbox = document.createElement('input');
  hotkeyCheckbox.type = 'checkbox';
  hotkeyCheckbox.checked = localStorage.getItem('ninja_hotkey_enabled') === 'true';
  hotkeyCheckbox.addEventListener('change', async () => {
    const enabled = await window.ninjaApi.setHotkeyEnabled(hotkeyCheckbox.checked);
    hotkeyCheckbox.checked = enabled; // reflect actual state — registration can fail (conflict)
    localStorage.setItem('ninja_hotkey_enabled', String(enabled));
  });
  hotkeyRow.innerHTML = `<span>Global show/hide hotkey (Ctrl/Cmd+Shift+Space)</span>`;
  hotkeyRow.appendChild(hotkeyCheckbox);
  box.appendChild(hotkeyRow);

  // Compact row density
  const densityRow = document.createElement('label');
  densityRow.className = 'settings-row';
  const densityCheckbox = document.createElement('input');
  densityCheckbox.type = 'checkbox';
  densityCheckbox.checked = localStorage.getItem('ninja_density') === 'compact';
  densityCheckbox.addEventListener('change', () => {
    localStorage.setItem('ninja_density', densityCheckbox.checked ? 'compact' : 'comfortable');
    applyDensity();
  });
  densityRow.innerHTML = `<span>Compact rows (denser list, base type in tooltip)</span>`;
  densityRow.appendChild(densityCheckbox);
  box.appendChild(densityRow);

  // Hide thinly-listed items (browse lists + movers only; never typed searches/favorites/mechanics)
  const thinRow = document.createElement('label');
  thinRow.className = 'settings-row';
  const thinCheckbox = document.createElement('input');
  thinCheckbox.type = 'checkbox';
  thinCheckbox.checked = hideThinEnabled();
  thinCheckbox.addEventListener('change', () => {
    if (thinCheckbox.checked) localStorage.setItem('ninja_hide_thin', '1');
    else localStorage.removeItem('ninja_hide_thin');
  });
  thinRow.innerHTML = `<span>Hide thinly-listed items (browse lists &amp; movers)</span>`;
  thinRow.appendChild(thinCheckbox);
  box.appendChild(thinRow);

  // Column alignment: default left, opt-in to push data columns to the right
  const columnsRow = document.createElement('label');
  columnsRow.className = 'settings-row';
  const columnsCheckbox = document.createElement('input');
  columnsCheckbox.type = 'checkbox';
  columnsCheckbox.checked = localStorage.getItem('ninja_columns') === 'right';
  columnsCheckbox.addEventListener('change', () => {
    localStorage.setItem('ninja_columns', columnsCheckbox.checked ? 'right' : 'left');
    applyColumns();
  });
  columnsRow.innerHTML = `<span>Move data columns to the right (price/trend/buttons)</span>`;
  columnsRow.appendChild(columnsCheckbox);
  box.appendChild(columnsRow);

  // Recent-searches bar visibility — separate toggle per game (the list itself is shared)
  for (const game of ['poe1', 'poe2']) {
    const row = document.createElement('label');
    row.className = 'settings-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = recentBarEnabled(game);
    cb.addEventListener('change', () => {
      localStorage.setItem(`ninja_recent_bar_${game}`, cb.checked ? 'on' : 'off');
      renderRecentSearchesBar();
    });
    row.innerHTML = `<span>Show recent searches bar — ${game === 'poe1' ? 'POE 1' : 'POE 2'}</span>`;
    row.appendChild(cb);
    box.appendChild(row);
  }

  // Notifications master toggle
  const notifRow = document.createElement('label');
  notifRow.className = 'settings-row';
  const notifCheckbox = document.createElement('input');
  notifCheckbox.type = 'checkbox';
  notifCheckbox.checked = notificationsEnabled;
  notifCheckbox.addEventListener('change', () => {
    notificationsEnabled = notifCheckbox.checked;
    localStorage.setItem('ninja_notifications_enabled', String(notificationsEnabled));
  });
  notifRow.innerHTML = `<span>Price alert notifications</span>`;
  notifRow.appendChild(notifCheckbox);
  box.appendChild(notifRow);

  // Web-request debug window — a separate window listing every HTTP request the app makes (opens/
  // closes a real window main-process side; the checkbox reflects whether it's currently open).
  const debugRow = document.createElement('label');
  debugRow.className = 'settings-row';
  const debugCheckbox = document.createElement('input');
  debugCheckbox.type = 'checkbox';
  window.ninjaApi.isRequestDebugOpen().then((open) => { debugCheckbox.checked = open; }).catch(() => {});
  debugCheckbox.addEventListener('change', async () => {
    const open = await window.ninjaApi.toggleRequestDebug();
    debugCheckbox.checked = open; // reflect actual state (e.g. window closed directly)
  });
  debugRow.innerHTML = `<span>Web request debug window (shows every request the app makes)</span>`;
  debugRow.appendChild(debugCheckbox);
  box.appendChild(debugRow);

  // Manage Alerts — opens a dedicated sub-view (renderAlertsView) listing every alert across
  // both games with per-alert enable/disable + remove, plus bulk actions. "Reset price alerts"
  // below stays as the one-click "disable everything" shortcut; this is the granular view.
  const alertsRow = document.createElement('div');
  alertsRow.className = 'settings-row';
  const totalAlertCount = alerts.poe1.length + alerts.poe2.length;
  const manageAlertsBtn = document.createElement('button');
  manageAlertsBtn.className = 'settings-reset-btn';
  manageAlertsBtn.textContent = `Manage Alerts (${totalAlertCount})`;
  manageAlertsBtn.addEventListener('click', () => {
    alertsViewOpen = true;
    renderAlertsView();
  });
  alertsRow.appendChild(manageAlertsBtn);
  box.appendChild(alertsRow);

  // Reset actions
  const resetHeading = document.createElement('div');
  resetHeading.className = 'settings-reset-heading';
  resetHeading.textContent = 'Reset';
  box.appendChild(resetHeading);

  const addResetRow = (label, handler, { confirmMessage, danger } = {}) => {
    const row = document.createElement('div');
    row.className = 'settings-row';
    const btn = document.createElement('button');
    btn.className = danger ? 'settings-reset-btn danger' : 'settings-reset-btn';
    btn.textContent = label;
    btn.addEventListener('click', async () => {
      if (confirmMessage && !(await showConfirmModal(confirmMessage))) return;
      try {
        await handler();
      } catch (err) {
        console.error(`${label} failed:`, err);
        dataStatus.textContent = `${label} failed: ${err.message}`;
      }
      renderRecentSearchesBar(); // reset actions may have cleared recents
      renderSettings();
    });
    row.appendChild(btn);
    box.appendChild(row);
  };

  addResetRow('Reset price alerts', resetPriceAlerts, {
    confirmMessage: 'Disable every price alert for both games? Their thresholds are kept, just turned off.',
  });
  addResetRow('Clear cache', clearCacheAction);
  addResetRow('Reset other settings', resetOtherSettings, {
    confirmMessage: 'Reset background refresh, active leagues, hotkey, notifications, UI scale, and currency unit to their defaults — and clear favorites and recent searches?',
  });
  addResetRow('Reset all', resetAllSettings, {
    confirmMessage: 'Reset everything — price alerts, cache, all other settings, favorites, recent searches, and theme?',
    danger: true,
  });

  resultsContainer.appendChild(box);
}

/**
 * "Manage Alerts" sub-view (Settings → Manage Alerts): every alert across BOTH games (alerts are
 * per-game, but this mirrors the "Active leagues" section's cross-game listing convention already
 * used in renderSettings above) with a per-alert enabled toggle + remove, and bulk actions.
 * `enabled` (not the `armed` re-notify guard — see checkAlerts) is what "active"/"disabled" means
 * here, matching resetPriceAlerts and the existing "Reset price alerts" settings action.
 */
function renderAlertsView() {
  resultsContainer.innerHTML = '';

  const box = document.createElement('div');
  box.className = 'settings-panel';

  const title = document.createElement('div');
  title.className = 'settings-title';
  title.innerHTML = `<span>Manage Alerts</span><button class="settings-close" title="Back to Settings" aria-label="Back to Settings">←</button>`;
  title.querySelector('.settings-close').addEventListener('click', () => {
    alertsViewOpen = false;
    renderSettings();
  });
  box.appendChild(title);

  const allAlerts = [
    ...alerts.poe2.map((a) => ({ alert: a, game: 'poe2' })),
    ...alerts.poe1.map((a) => ({ alert: a, game: 'poe1' })),
  ];
  const armedCount = allAlerts.filter(({ alert }) => alert.enabled !== false).length;
  const disabledCount = allAlerts.length - armedCount;

  const summary = document.createElement('div');
  summary.className = 'alerts-summary';
  summary.textContent = `Active Alerts · ${armedCount} armed, ${disabledCount} disabled`;
  box.appendChild(summary);

  if (allAlerts.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `<p>No price alerts set. Click the 🔔 bell icon on any item to add one.</p>`;
    box.appendChild(empty);
    resultsContainer.appendChild(box);
    return;
  }

  // Bulk actions — grouped together (not settings-row's space-between, which would push these
  // two complementary actions to opposite far ends of the box) since they're a pair.
  const bulkRow = document.createElement('div');
  bulkRow.className = 'alerts-bulk-actions';
  const disableAllBtn = document.createElement('button');
  disableAllBtn.className = 'settings-reset-btn';
  disableAllBtn.textContent = 'Disable all';
  disableAllBtn.addEventListener('click', () => {
    for (const game of ['poe1', 'poe2']) {
      for (const a of alerts[game]) a.enabled = false;
      saveAlerts(game);
    }
    renderAlertsView();
  });
  const enableAllBtn = document.createElement('button');
  enableAllBtn.className = 'settings-reset-btn';
  enableAllBtn.textContent = 'Enable all';
  enableAllBtn.addEventListener('click', () => {
    for (const game of ['poe1', 'poe2']) {
      for (const a of alerts[game]) a.enabled = true;
      saveAlerts(game);
    }
    renderAlertsView();
  });
  bulkRow.appendChild(disableAllBtn);
  bulkRow.appendChild(enableAllBtn);
  box.appendChild(bulkRow);

  const list = document.createElement('div');
  list.className = 'alerts-list';
  for (const { alert, game } of allAlerts) {
    const row = document.createElement('div');
    row.className = 'alert-row';

    const enabledCb = document.createElement('input');
    enabledCb.type = 'checkbox';
    enabledCb.checked = alert.enabled !== false;
    enabledCb.title = 'Alert armed';
    enabledCb.setAttribute('aria-label', `Alert armed for ${alert.name}`);
    enabledCb.addEventListener('change', () => {
      alert.enabled = enabledCb.checked;
      saveAlerts(game);
      renderAlertsView();
    });
    row.appendChild(enabledCb);

    const info = document.createElement('div');
    info.className = 'alert-info';
    const arrow = alert.direction === 'below' ? '▼' : '▲';
    info.innerHTML = `
      <span class="alert-name">${escapeHtml(alert.name)}${alert.variant ? `<span class="item-variant-tag">${escapeHtml(alert.variant)}</span>` : ''}</span>
      <span class="alert-game-tag">${game.toUpperCase()}</span>
      <span class="alert-condition">${arrow} ${alert.direction} ${escapeHtml(String(alert.threshold))} ${escapeHtml(alert.unit || '')}</span>
    `;
    row.appendChild(info);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'alert-remove-btn';
    removeBtn.textContent = '✕';
    removeBtn.title = `Remove alert for ${alert.name}`;
    removeBtn.setAttribute('aria-label', `Remove alert for ${alert.name}`);
    removeBtn.addEventListener('click', () => {
      alerts[game] = alerts[game].filter((a) => a !== alert);
      saveAlerts(game);
      renderAlertsView();
    });
    row.appendChild(removeBtn);

    list.appendChild(row);
  }
  box.appendChild(list);

  resultsContainer.appendChild(box);
}

// ── Exchange-rate ticker ────────────────────

/** Find a row in the current game's cached `currency` category (used for the Divine ticker row). */
function findCurrencyRow(match) {
  const cur = (cachedData[currentGame] || {}).currency;
  return cur && Array.isArray(cur.items) ? cur.items.find(match) || null : null;
}

/** Render the persistent Divine⇄base rate strip — POE2 shows Divine⇄Exalted, POE1 Divine⇄Chaos,
 * driven off the live `__meta.rates` table. Hidden entirely when rates are unavailable (the documented
 * empty-rates fallback) rather than showing "= ?". Clicks through to the Divine row on poe.ninja. */
function renderRateTicker() {
  const el = document.getElementById('rate-ticker');
  if (!el) return;
  const gameData = cachedData[currentGame] || {};
  const rates = effectiveRates(gameData);
  const base = currentGame === 'poe2' ? 'Exalted' : 'Chaos';
  const n = rates ? convertAmount(1, 'Divine', base, rates) : null;
  if (n === null) { el.style.display = 'none'; el.innerHTML = ''; el.onclick = null; return; }
  const divineRow = findCurrencyRow((i) => i.id === 'divine' || /^divine( orb)?$/i.test(i.name));
  const spark = divineRow ? renderSparkline(divineRow.trend) : '';
  const change = (divineRow && divineRow.changePercent) || '';
  const changeClass = change.startsWith('+') ? 'positive' : change.startsWith('-') ? 'negative' : '';
  el.style.display = '';
  el.title = 'Divine exchange rate — click to open on poe.ninja';
  el.innerHTML = `
    <span class="rate-ticker-label">1 Divine =</span>
    <span class="rate-ticker-value">${escapeHtml(trimNumber(n))} ${escapeHtml(base)}</span>
    ${spark}
    ${change ? `<span class="item-change ${changeClass}">${escapeHtml(change)}</span>` : ''}
  `;
  el.onclick = divineRow ? () => openInPoeNinjaCategory('currency', divineRow.name) : null;
}

// ── Movers & Shakers ────────────────────────

const MOVERS_LIMIT = 12;
const MOVERS_MIN_BASE = 1; // value floor in base currency — cheap items swing ±hundreds of % and would dominate

/** Biggest 7-day gainers/losers across every cached category, floored to skip cheap-item noise.
 * Uses the numeric `changeValue` (poe.ninja's 7-day sparkline totalChange) added in normalizeRow. */
function getMovers(gameData, rates, limit = MOVERS_LIMIT, query = '') {
  const hideThin = hideThinEnabled();
  let thinHidden = 0;
  const base = currentGame === 'poe2' ? 'Exalted' : 'Chaos';
  const flat = [];
  for (const [category, entry] of categoryEntries(gameData)) {
    if (!entry || !Array.isArray(entry.items)) continue;
    for (const item of entry.items) {
      if (typeof item.changeValue !== 'number' || item.amount === null) continue;
      if (query && !itemMatches(item, query)) continue;
      if (rates && rates.primary) {
        const inBase = convertAmount(item.amount, item.unit, base, rates);
        if (inBase === null || inBase < MOVERS_MIN_BASE) continue; // floor out cheap ±300% noise
      } // rates unknown: skip the floor rather than dropping every row
      if (hideThin && isThinListing(item)) { thinHidden++; continue; }
      flat.push({ item, category, change: item.changeValue });
    }
  }
  flat.sort((a, b) => b.change - a.change);
  return {
    thinHidden,
    gainers: flat.filter((x) => x.change > 0).slice(0, limit),
    losers: flat.filter((x) => x.change < 0).slice(-limit).reverse(),
  };
}

const MOVERS_VIEW_SHOWN = 50; // rows per list in the Top Gainers/Losers view before "Show more"

/** The Top Gainers/Losers view: ★ Favorites + ▲ gainers + ▼ losers (50 each, "Show more" for the rest),
 * no merged item list. A typed query filters favorites and movers alike via itemMatches. Never touches
 * searchAllView, so a background re-render stays on this view (see rerenderSearchAll). */
function renderTopMoversView(query, gameData, rates) {
  let favCount = 0;
  const favSection = buildFavoritesSection(query, () => renderResults(query));
  if (favSection) {
    resultsContainer.appendChild(favSection);
    favCount = Number(favSection.dataset.count || 0);
  }
  const movers = getMovers(gameData, rates, Infinity, query);
  let moverCount = 0;
  for (const [key, title, list] of [
    ['__gainers', '▲ Top Gainers (7d)', movers.gainers],
    ['__losers', '▼ Top Losers (7d)', movers.losers],
  ]) {
    if (list.length === 0) continue;
    moverCount += list.length;
    const limit = categoryRenderLimit[key] || MOVERS_VIEW_SHOWN;
    resultsContainer.appendChild(buildCollapsibleSection(key, title, list.length, '', (itemsDiv) => {
      const liqMax = liquidityMaxOf(list.map((m) => m.item));
      list.slice(0, limit).forEach(({ item, category }) => itemsDiv.appendChild(buildItemRow(item, category, query, rates, '', liqMax)));
      appendShowMoreIfNeeded(itemsDiv, key, list.length, limit, () => renderResults(query));
    }));
  }
  const thinNote = thinHiddenNote(movers.thinHidden);
  if (thinNote && moverCount > 0) resultsContainer.appendChild(thinNote);
  if (favCount === 0 && moverCount === 0) {
    resultsContainer.innerHTML = query
      ? `<div class="no-results">No gainers/losers or favorites match "${escapeHtml(query)}" in ${currentGame.toUpperCase()}</div>`
      : `<div class="empty-state"><p>No price movement to show yet — pin a favorite or wait for the next refresh.</p></div>`;
  }
  dataStatus.textContent = `${moverCount} movers${favCount ? `, ${favCount} favorites` : ''}`;
}

// The category-by-category browsing list this used to render is now the permanent left sidebar
// (see renderCategorySidebar) — the overview keeps only Favorites + Recent searches. Runs with
// Search All as the active scope (never null — see SEARCH_ALL_SCOPE) so the sidebar highlight and
// search-bar placeholder stay correct; it's renderForQuery's empty-query branch that decides to
// show this overview instead of Search All's full merged list, not categoryScope itself.
function showOverview() {
  updateSearchClearButton();
  hideSearchHistoryDropdown();
  categoryScope = SEARCH_ALL_SCOPE;
  searchAllView = 'overview';
  renderCategorySidebar();
  const gameData = cachedData[currentGame] || {};
  // No network here: showOverview re-runs on every background-fetch progress tick, so refreshing
  // favorites from it would hammer poe.ninja. refreshFavoriteCategories is triggered only by explicit
  // entry points — clicking Search All/Favs, switching games, and app start.

  if (!hasEconomyData(gameData)) {
    // Distinct "nothing to show" cases — critically, don't sit on a never-resolving skeleton when
    // the fetch has actually finished empty (a brand-new league poe.ninja hasn't priced yet).
    // Order matters: a real fetch failure must win even when no categories are cached yet, otherwise
    // a first-launch network error would be masked as "still loading". Fetch in flight → skeletons;
    // load failure → connection message; nothing fetched yet → skeletons (brief pre-prime window);
    // otherwise fetched-but-empty → the new-league notice. Favorites stay visible above it either way.
    const skeleton = `<div class="results-loading"><p>Fetching economy data…</p>${skeletonRows(8, 'skeleton-result')}</div>`;
    let html;
    if (fetching[currentGame]) {
      html = skeleton;
    } else if (lastFetchError[currentGame]) {
      html = `<div class="empty-state"><p>Couldn't load economy data — check your connection and try Refresh.</p></div>`;
    } else if (categoryEntries(gameData).length === 0) {
      html = skeleton;
    } else {
      const league = leagueDisplayName(currentGame, currentLeague[currentGame]);
      html = `<div class="empty-state empty-state-league"><div>` +
        `<p class="empty-state-title">No economy data for ${escapeHtml(league)} yet</p>` +
        `<p>This league just started — poe.ninja publishes prices once trading gets going. ` +
        `The app re-checks on each launch and background refresh; use Refresh to check now.</p></div></div>`;
    }
    resultsContainer.innerHTML = html;
    const favSection = buildFavoritesSection('', () => showOverview());
    if (favSection) resultsContainer.insertBefore(favSection, resultsContainer.firstChild);
    return;
  }

  resultsContainer.innerHTML = '';

  const favSection = buildFavoritesSection('', () => showOverview());
  if (favSection) resultsContainer.appendChild(favSection);

  // Gainers/losers live only in the dedicated Top Gainers/Losers view (renderTopMoversView).

  if (resultsContainer.children.length === 0) {
    resultsContainer.innerHTML = `<div class="empty-state"><p>Pin a favorite or search to see it here — browse categories on the left, or open Top Gainers/Losers.</p></div>`;
  }

  updateStatus(); // clears any stale status text left over from a previous search (e.g. "no exact match…")
}

// ── Favorites on Search All ─────────────────

// Which Search All presentation is on screen ('overview' | 'list'), so a post-refresh re-render
// can restore the same one instead of collapsing the merged list back into the overview.
let searchAllView = 'overview';
// Set around re-renders that must NOT re-trigger refreshFavoriteCategories (its own post-fetch
// re-render, and pin/unpin re-renders) — this is the infinite-loop guard.
let suppressFavRefresh = false;
let favRefreshInFlight = null;

/** The "★ Favorites" collapsible section (live rows + greyed placeholders for unresolved ones), or
 * null when there's nothing to show. With a `query`, only favorites whose name matches it. */
function buildFavoritesSection(query, onShowMore) {
  const gameData = cachedData[currentGame] || {};
  const rates = effectiveRates(gameData);
  const q = (query || '').toLowerCase();
  const favoriteItems = getFavoriteItems(currentGame).filter((f) =>
    !q || (f.missing ? (f.name.toLowerCase().includes(q) || (f.variant || '').toLowerCase().includes(q)) : itemMatches(f.item, q)));
  if (favoriteItems.length === 0) return null;
  const limit = categoryRenderLimit['__favorites'] || RENDER_CAP;
  const section = buildCollapsibleSection('__favorites', '★ Favorites', favoriteItems.length, '', (itemsDiv) => {
    favoriteItems.slice(0, limit).forEach((f) => {
      itemsDiv.appendChild(f.missing
        ? buildMissingFavoriteRow(f, q)
        : buildItemRow(f.item, f.category, q, rates));
    });
    appendShowMoreIfNeeded(itemsDiv, '__favorites', favoriteItems.length, limit, onShowMore);
  });
  section.dataset.count = String(favoriteItems.length);
  return section;
}

/** Greyed placeholder for a favorite with no live price row: name + category + reason; ★ unpins. */
function buildMissingFavoriteRow({ category, name, variant, reason }, query) {
  const row = document.createElement('div');
  row.className = 'item-row item-missing';
  row.dataset.itemName = name;
  row.dataset.category = category;
  row.innerHTML = `
    <span class="item-name">${query ? highlightText(name, query) : escapeHtml(name)}${variantTagHtml({ variant }, query)}</span>
    <span class="item-trend"></span>
    <span class="item-price"></span>
    <span class="item-change-cell"></span>
    <span class="item-tag-cell"><span class="item-mechanic-tag">${escapeHtml(formatCategoryName(category))}</span></span>
    <span class="item-actions">
      <button class="item-favorite active" title="Unpin from favorites">★</button>
    </span>
    <span class="item-missing-reason">${escapeHtml(reason)}</span>
  `;
  row.querySelector('.item-favorite').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleFavorite(currentGame, category, name, variant);
    suppressFavRefresh = true;
    try { renderForQuery(searchInput.value.trim().toLowerCase()); } finally { suppressFavRefresh = false; }
  });
  return row;
}

/** Re-fetch every category the game's favorites live in (parallel, ONE reload/alert-check/re-render
 * afterwards). Not rate-limited and button-less — runs on every landing on Search All. Slugs already
 * mid-refresh are skipped; a module-level in-flight promise stops rapid clicks stacking. */
function refreshFavoriteCategories(game) {
  if (favRefreshInFlight) return favRefreshInFlight;
  const league = currentLeague[game];
  if (!league) return Promise.resolve();
  const slugs = favoriteCategorySlugs(game).filter((slug) => !categoryRefreshing[slug]);
  if (slugs.length === 0) return Promise.resolve();

  for (const slug of slugs) categoryRefreshing[slug] = true;
  // Show 'loading…' placeholders for anything not cached yet, right away.
  if (currentGame === game && isFavoritesScope(categoryScope) && !settingsOpen && getFavoriteItems(game).some((f) => f.missing)) rerenderSearchAll();
  favRefreshInFlight = (async () => {
    try {
      await Promise.all(slugs.map((slug) => window.ninjaApi.fetchCategory(game, league, slug)
        .catch((err) => console.error(`refreshFavoriteCategories(${slug}) failed:`, err))));
      const freshCache = await reloadCache(game);
      checkAlerts(game, freshCache);
    } catch (err) {
      console.error('refreshFavoriteCategories failed:', err);
    } finally {
      for (const slug of slugs) categoryRefreshing[slug] = false;
      favRefreshInFlight = null;
    }
    if (currentGame === game && currentLeague[game] === league && isFavoritesScope(categoryScope) && !settingsOpen) {
      rerenderSearchAll();
    }
  })();
  return favRefreshInFlight;
}

/** Scopes that show the ★ Favorites section and so re-render after refreshFavoriteCategories. */
function isFavoritesScope(scope) {
  return scope === SEARCH_ALL_SCOPE || scope === TOP_MOVERS_SCOPE;
}

/** Re-render whichever Search All presentation is showing, without re-triggering the refresh. */
function rerenderSearchAll() {
  const q = searchInput.value.trim().toLowerCase();
  if (q.length === 1) return;
  suppressFavRefresh = true;
  try {
    if (q.length >= 2 || searchAllView === 'list' || categoryScope === TOP_MOVERS_SCOPE) renderResults(q);
    else showOverview();
  } finally {
    suppressFavRefresh = false;
  }
}

// Manual per-category/per-super-category refreshes are throttled per league+game so a user (or a
// misbehaving hotkey/macro) can't hammer poe.ninja by mashing the refresh icon — the same category
// is capped at 2 manual refreshes per rolling hour. The category's own "updated Xm ago" timestamp
// still reflects the underlying data's real age; this only gates the manual re-fetch action.
// Not a user-facing setting — a release-time flag only, flip and ship to turn this on/off.
const REFRESH_RATE_LIMIT_ENABLED = false;
const REFRESH_RATE_LIMIT_COUNT = 2;
const REFRESH_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

function loadRefreshHistory() {
  try {
    refreshHistory = JSON.parse(localStorage.getItem('ninja_refresh_history') || '{}');
  } catch {
    refreshHistory = {};
  }
}

function saveRefreshHistory() {
  localStorage.setItem('ninja_refresh_history', JSON.stringify(refreshHistory));
}

/** Drops timestamps older than the rate-limit window and returns the surviving list for `key`. */
function recentRefreshes(key) {
  const cutoff = Date.now() - REFRESH_RATE_LIMIT_WINDOW_MS;
  const pruned = (refreshHistory[key] || []).filter((ts) => ts > cutoff);
  refreshHistory[key] = pruned;
  return pruned;
}

/** Returns null if refreshing `key` is allowed right now, or an informative, polite denial
 * message (naming `label` and how long until a slot frees up) if the user has already used both
 * of their refreshes for it within the last hour. */
function checkRefreshRateLimit(key, label) {
  if (!REFRESH_RATE_LIMIT_ENABLED) return null;
  const history = recentRefreshes(key);
  if (history.length < REFRESH_RATE_LIMIT_COUNT) return null;
  const oldestInWindow = Math.min(...history);
  const retryInMin = Math.max(1, Math.ceil((oldestInWindow + REFRESH_RATE_LIMIT_WINDOW_MS - Date.now()) / 60000));
  return `You've already refreshed "${label}" twice in the last hour, so it's due for a short rest. `
    + `Please try again in about ${retryInMin} minute${retryInMin === 1 ? '' : 's'} — this keeps poe.ninja's `
    + `servers happy, and your existing data is still recent in the meantime. Thanks for understanding!`;
}

function recordRefresh(key) {
  if (!REFRESH_RATE_LIMIT_ENABLED) return;
  if (!refreshHistory[key]) refreshHistory[key] = [];
  refreshHistory[key].push(Date.now());
  saveRefreshHistory();
}

/** Refresh a single category on demand (backed by the existing fetch-category IPC, previously unused by the UI). */
async function refreshCategoryNow(category, buttonEl) {
  if (categoryRefreshing[category]) return;
  const game = currentGame;
  const league = currentLeague[game];
  if (!league) return;

  const rateLimitKey = `${game}|${league}|${category}`;
  const denial = checkRefreshRateLimit(rateLimitKey, formatCategoryName(category));
  if (denial) {
    showRateLimitNotice(denial);
    return;
  }

  categoryRefreshing[category] = true;
  buttonEl.classList.add('spinning');
  buttonEl.disabled = true;
  recordRefresh(rateLimitKey);
  try {
    await window.ninjaApi.fetchCategory(game, league, category);
    const freshCache = await reloadCache(game);
    checkAlerts(game, freshCache);
    if (currentGame === game) renderForQuery(searchInput.value.trim().toLowerCase());
  } catch (err) {
    console.error(`refreshCategoryNow(${category}) failed:`, err);
  } finally {
    categoryRefreshing[category] = false;
  }
}

/** Batched version of refreshCategoryNow for a super category's group refresh — fetches every
 * member slug in parallel, then does ONE reloadCache/checkAlerts/renderForQuery pass afterward
 * instead of one per slug (looping refreshCategoryNow N times would work but redundantly reload
 * the whole cache and re-render N times over). Slugs already mid-refresh (e.g. a per-category
 * refresh in flight) are skipped rather than double-fetched. Rate-limited as ONE action keyed by
 * `groupKey` (the super category), independent of each member category's own individual limit. */
async function refreshCategoriesNow(slugs, buttonEl, groupKey, groupLabel) {
  const toFetch = slugs.filter((slug) => !categoryRefreshing[slug]);
  if (toFetch.length === 0) return;
  const game = currentGame;
  const league = currentLeague[game];
  if (!league) return;

  const rateLimitKey = `${game}|${league}|super:${groupKey}`;
  const denial = checkRefreshRateLimit(rateLimitKey, groupLabel);
  if (denial) {
    showRateLimitNotice(denial);
    return;
  }

  for (const slug of toFetch) categoryRefreshing[slug] = true;
  buttonEl.classList.add('spinning');
  buttonEl.disabled = true;
  recordRefresh(rateLimitKey);
  try {
    await Promise.all(toFetch.map((slug) => window.ninjaApi.fetchCategory(game, league, slug)));
    const freshCache = await reloadCache(game);
    checkAlerts(game, freshCache);
    if (currentGame === game) renderForQuery(searchInput.value.trim().toLowerCase());
  } catch (err) {
    console.error(`refreshCategoriesNow(${toFetch.join(',')}) failed:`, err);
  } finally {
    for (const slug of toFetch) categoryRefreshing[slug] = false;
  }
}

/** Copy an item's name to the clipboard (for pasting into trade chat), with brief visual feedback. */
async function copyItemName(name, buttonEl) {
  try {
    await navigator.clipboard.writeText(name);
    const original = buttonEl.textContent;
    buttonEl.textContent = '✓';
    buttonEl.classList.add('copied');
    setTimeout(() => {
      buttonEl.textContent = original;
      buttonEl.classList.remove('copied');
    }, 1000);
  } catch (err) {
    console.error('copyItemName failed:', err);
  }
}

// "Auto" tries these in order and shows the first one whose converted value is >= 1 (avoids
// tiny fractions like "0.00095 Divine" for a cheap item in an otherwise expensive category) —
// falls back to Chaos's value even if it's still < 1 ("then go super small values"), since
// there's no smaller common unit left to try.
const AUTO_UNIT_PRIORITY = ['Divine', 'Exalted', 'Chaos'];

/** Render an item's value in the user's chosen display currency. "Auto" picks whichever of
 * Divine/Exalted/Chaos keeps the number readable (see AUTO_UNIT_PRIORITY) rather than just
 * passing through the item's raw native unit, which could be a tiny fraction. */
function formatDisplayValue(item, rates) {
  if (item.amount === null || !rates) return item.value;

  if (displayUnit === 'Auto') {
    let smallestFallback = null;
    for (const unit of AUTO_UNIT_PRIORITY) {
      const converted = convertAmount(item.amount, item.unit, unit, rates);
      if (converted === null) continue;
      if (converted >= 1) return `${trimNumber(converted)} ${unit}`;
      smallestFallback = { converted, unit }; // last one wins — AUTO_UNIT_PRIORITY ends at Chaos
    }
    return smallestFallback ? `${trimNumber(smallestFallback.converted)} ${smallestFallback.unit}` : item.value;
  }

  const converted = convertAmount(item.amount, item.unit, displayUnit, rates);
  if (converted === null) return item.value; // no conversion rate available — fall back to native unit
  return `${trimNumber(converted)} ${displayUnit}`;
}

/**
 * Convert a value from one currency unit to another using a league's exchange-rate table
 * ({ primary, rates }), where rates[unit] = "how many `unit` equal 1 primary". Returns null if
 * either unit has no known rate (caller should fall back to displaying the original value).
 */
function convertAmount(amount, fromUnit, toUnit, { primary, rates }) {
  if (fromUnit.toLowerCase() === toUnit.toLowerCase()) return amount;

  let primaryAmount;
  if (fromUnit.toLowerCase() === primary.toLowerCase()) {
    primaryAmount = amount;
  } else {
    const fromKey = Object.keys(rates).find((k) => k.toLowerCase() === fromUnit.toLowerCase());
    if (!fromKey || !rates[fromKey]) return null;
    primaryAmount = amount / rates[fromKey];
  }

  if (toUnit.toLowerCase() === primary.toLowerCase()) return primaryAmount;
  const toKey = Object.keys(rates).find((k) => k.toLowerCase() === toUnit.toLowerCase());
  if (!toKey || !rates[toKey]) return null;
  return primaryAmount * rates[toKey];
}

function trimNumber(n) {
  return parseFloat(n.toPrecision(4)).toString();
}

/** A tiny inline SVG sparkline from a 7-point trend array (may contain null gaps). Empty string if
 * there aren't at least 2 usable points — not worth rendering a flat/meaningless line. */
function renderSparkline(trend) {
  if (!Array.isArray(trend)) return '';
  const points = trend.map((v, i) => (typeof v === 'number' ? { x: i, y: v } : null)).filter(Boolean);
  if (points.length < 2) return '';

  const width = 40;
  const height = 14;
  const xs = trend.length - 1;
  const ys = points.map((p) => p.y);
  const min = Math.min(...ys);
  const max = Math.max(...ys);
  const range = max - min || 1;

  const coords = points
    .map((p) => `${(p.x / xs) * width},${height - ((p.y - min) / range) * height}`)
    .join(' ');
  const trendClass = points[points.length - 1].y >= points[0].y ? 'positive' : 'negative';

  return `<svg class="sparkline ${trendClass}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <polyline points="${coords}" fill="none" stroke="currentColor" stroke-width="1.5" />
  </svg>`;
}

function clearResults() {
  updateSearchClearButton();
  resultsContainer.innerHTML = `<div class="empty-state"><p>Type something to search</p></div>`;
}

// ── Data Fetching ───────────────────────────

async function detectLeagues() {
  // POE2 is detected and fetched first — it's the priority game, and the old POE1-first
  // ordering meant POE2 data could take up to an hour longer than necessary to appear.
  try {
    const poe2Leagues = await window.ninjaApi.getLeagues('poe2');
    detectedLeagues.poe2 = poe2Leagues;
    applyDefaultActiveLeagues(poe2Leagues);
    if (poe2Leagues.length > 0) {
      const saved = localStorage.getItem('ninja_league_poe2');
      const resolved = poe2Leagues.some((l) => l.slug === saved) ? saved : poe2Leagues[0].slug;
      if (resolved !== currentLeague.poe2) {
        // The league we guessed at init (or had none) wasn't valid — reload cache for the
        // now-resolved league before startFetchIfEmpty checks it below.
        currentLeague.poe2 = resolved;
        await reloadCache('poe2');
        if (currentGame === 'poe2') renderForQuery(searchInput.value.trim().toLowerCase());
        loadLiveCategories('poe2').catch((err) => console.error('loadLiveCategories error:', err));
      }
    }
  } catch (err) {
    console.error('Failed to detect POE2 leagues:', err);
    showError(`Couldn't reach poe.ninja for POE2 leagues — ${err.message}`, 'poe2');
  }
  updateLeagueSelector(currentGame);
  if (currentGame === 'poe2') updateWindowTitle();
  await startFetchIfEmpty('poe2', currentLeague.poe2);

  try {
    const poe1Leagues = await window.ninjaApi.getLeagues('poe1');
    detectedLeagues.poe1 = poe1Leagues;
    if (poe1Leagues.length > 0) {
      const saved = localStorage.getItem('ninja_league_poe1');
      const resolved = poe1Leagues.some((l) => l.slug === saved) ? saved : poe1Leagues[0].slug;
      if (resolved !== currentLeague.poe1) {
        currentLeague.poe1 = resolved;
        await reloadCache('poe1');
        if (currentGame === 'poe1') renderForQuery(searchInput.value.trim().toLowerCase());
        loadLiveCategories('poe1').catch((err) => console.error('loadLiveCategories error:', err));
      }
    }
  } catch (err) {
    console.error('Failed to detect POE1 leagues:', err);
    showError(`Couldn't reach poe.ninja for POE1 leagues — ${err.message}`, 'poe1');
  }
  updateLeagueSelector(currentGame);
  if (currentGame === 'poe1') updateWindowTitle();
  await startFetchIfEmpty('poe1', currentLeague.poe1);
}

/**
 * Only starts a fetch if we have no cached data yet (for the currently selected league).
 */
async function startFetchIfEmpty(game, league) {
  if (!league) return;

  const gameData = cachedData[game] || {};
  // Skip only when there's already PRICED data — not merely cached category keys. A returning launch
  // on a brand-new league has an all-empty cache (categories present, items:[]); re-fetch it so the
  // moment poe.ninja publishes prices the app picks them up, instead of skipping forever. This is
  // the only fetch path for the on-screen current league, so the empty-league re-fetch depends on it.
  if (hasEconomyData(gameData)) {
    console.log(`Already have priced data for ${game}/${league}, skipping initial fetch`);
    return;
  }

  fetching[game] = true;
  if (currentGame === game) {
    dataStatus.textContent = `Fetching ${game.toUpperCase()}…`;
    resultsContainer.setAttribute('aria-busy', 'true');
  }
  try {
    await window.ninjaApi.startFetch(game, league, favoriteCategorySlugs(game));
    lastFetchError[game] = null; // clears any previously-shown "Failed to load" for this game
    if (game === currentGame) dismissError();
  } catch (err) {
    console.error(`startFetchIfEmpty(${game}/${league}) failed:`, err);
    showError(err.message, game);
  } finally {
    fetching[game] = false;
    if (currentGame === game) updateStatus();
  }
}

// ── Manual Refresh Button ───────────────────
// Fire-and-forget: startFetch runs in background (~60 min), onFetchProgress updates data progressively
btnRefresh.addEventListener('click', () => {
  btnRefresh.style.color = 'var(--accent)';
  btnRefresh.disabled = true;

  const game = currentGame;
  const league = currentLeague[game];
  if (league) {
    fetching[game] = true;
    dataStatus.textContent = `Refreshing ${game.toUpperCase()}…`;
    resultsContainer.setAttribute('aria-busy', 'true');
    dismissError(); // a manual refresh is the user's own retry — clear any stale failure banner
    // Fire in background — onFetchProgress will reload cache as categories complete
    window.ninjaApi.startFetch(game, league, favoriteCategorySlugs(game))
      .then(() => { lastFetchError[game] = null; })
      .catch((err) => {
        console.error(`Manual refresh(${game}/${league}) failed:`, err);
        showError(err.message, game);
      })
      .finally(() => {
        fetching[game] = false;
        if (currentGame === game) updateStatus();
      });
  }

  // Re-enable button immediately — fetch runs in background
  setTimeout(() => {
    btnRefresh.style.color = '';
    btnRefresh.disabled = false;
  }, 500);
});

// ── Background Refresh Timer ────────────────

let refreshTimer = null;
let refreshCountdownTimer = null;
let nextRefreshAt = 0;

/** "Next full refresh in 2h37m12s (3h)": time left until the next background refresh, then the interval. */
function updateRefreshCountdown() {
  const remainingMs = Math.max(0, nextRefreshAt - Date.now());
  nextRefreshEl.textContent =
    `Next full refresh in ${formatCountdown(remainingMs)} (${formatDuration(refreshIntervalMs)})`;
}

// When the last background refresh started, persisted so the schedule survives an app restart: a
// refresh that came due while the app was closed runs right after startup instead of a full interval
// later. A missing/invalid stamp (first launch after this was added) counts as "just refreshed" so an
// upgrade or fresh install doesn't add a full fetch on top of startup's own empty-cache priming.
const LAST_REFRESH_KEY = 'ninja_last_full_refresh';

function lastFullRefreshAt() {
  const now = Date.now();
  const stored = Number(localStorage.getItem(LAST_REFRESH_KEY));
  if (Number.isFinite(stored) && stored > 0 && stored <= now) return stored;
  localStorage.setItem(LAST_REFRESH_KEY, String(now));
  return now;
}

/** Show the countdown label before the timer is armed (startup waits for league detection first). */
function showRefreshCountdownPreview() {
  nextRefreshAt = lastFullRefreshAt() + refreshIntervalMs;
  updateRefreshCountdown();
  clearInterval(refreshCountdownTimer);
  refreshCountdownTimer = setInterval(updateRefreshCountdown, 1000);
}

/**
 * (Re)arm the background refresh. The first run fires when the interval since the LAST refresh
 * (persisted across restarts) runs out, immediately if that's already past; later runs repeat every
 * interval. Called at startup (after league detection) and whenever the interval setting changes.
 */
function startRefreshTimer() {
  clearTimeout(refreshTimer);
  clearInterval(refreshTimer);
  clearInterval(refreshCountdownTimer);

  nextRefreshAt = lastFullRefreshAt() + refreshIntervalMs;
  updateRefreshCountdown();
  refreshCountdownTimer = setInterval(updateRefreshCountdown, 1000);

  refreshTimer = setTimeout(() => {
    refreshTimer = setInterval(runBackgroundRefresh, refreshIntervalMs);
    runBackgroundRefresh();
  }, Math.max(0, nextRefreshAt - Date.now()));
}

async function runBackgroundRefresh() {
  localStorage.setItem(LAST_REFRESH_KEY, String(Date.now()));
  nextRefreshAt = Date.now() + refreshIntervalMs;
  updateRefreshCountdown();
  console.log('Background refresh triggered');
  // Only the game+leagues the user has marked active — a POE2-only player should never trigger
  // a POE1 fetch. POE2-first ordering preserved by sorting, matching the app-wide priority.
  const targets = [...activeLeagues].sort((a, b) => (a.game === 'poe2' ? 0 : 1) - (b.game === 'poe2' ? 0 : 1));
  const games = [...new Set(targets.map((t) => t.game))];

  for (const game of games) {
    fetching[game] = true;
    if (currentGame === game) resultsContainer.setAttribute('aria-busy', 'true');
  }
  try {
    for (const { game, leagueSlug } of targets) {
      await window.ninjaApi.startFetch(game, leagueSlug, favoriteCategorySlugs(game));
    }
  } catch (err) {
    // Don't let a rejected startFetch (e.g. a main-process error) skip the cache reload below —
    // whatever categories DID complete before the failure should still show up. Existing cached
    // data (this is a refresh, not the initial fetch) means it's not a hard failure for the
    // user — surface it, but updateStatus() only turns it into "Failed to load" status text
    // when there's no cached data at all, so a stale-but-valid cache stays the primary message.
    console.error('Background refresh failed:', err);
    for (const game of games) showError(`Background refresh failed — ${err.message}`, game);
  } finally {
    for (const game of games) fetching[game] = false;
  }

  try {
    for (const game of games) await reloadCache(game);
    updateStatus();
  } catch (err) {
    console.error('Background refresh cache reload failed:', err);
  }
}

/**
 * Show the dismissable error banner + record the failure so updateStatus() can distinguish
 * "Failed to load" from "No data loaded" in the status bar. `game` defaults to currentGame —
 * background/other-game failures still record lastFetchError so switching to that game later
 * shows the right status, but only bring up the banner itself if it's the game on screen right now.
 */
function showError(message, game = currentGame) {
  lastFetchError[game] = message;
  if (game !== currentGame) return;
  errorBanner.classList.remove('info');   // this is a real error — red styling, not the info variant
  newCategoryNoticeActive = false;
  errorMessageEl.textContent = message;
  errorBanner.style.display = 'flex';
}

function dismissError() {
  errorBanner.style.display = 'none';
  newLeagueNoticeActive = false;
  newCategoryNoticeActive = false;
}

/** Display name for a league slug (from the live index-state list), falling back to the slug. */
function leagueDisplayName(game, slug) {
  return ((detectedLeagues[game] || []).find((l) => l.slug === slug) || {}).displayName || slug || 'this league';
}

/** True if this cache holds at least one priced row in any category (ignores the reserved __meta). */
function hasEconomyData(gameData) {
  return categoryEntries(gameData).some(([, e]) => e && Array.isArray(e.items) && e.items.length > 0);
}

// True while the banner is being used for the informational new-league notice (not an error), so
// clearNewLeagueNotice can retract it once data arrives without disturbing a real error banner.
let newLeagueNoticeActive = false;

/** A refresh that produced categories but zero priced rows across all of them, with no fetch error
 * — i.e. poe.ninja simply has no economy for this league yet (a fresh league in its first hours).
 * Requires ALL categories empty (not just currency), so a partially-populated league — priced stash
 * items but no currency market yet — is correctly NOT flagged. Distinct from "still fetching",
 * "nothing fetched yet", and a genuine load failure. */
function leagueHasNoEconomyData(gameData, game) {
  if (categoryEntries(gameData).length === 0) return false;  // nothing fetched yet — not "empty league"
  if (lastFetchError[game]) return false;                    // a failure, not an empty league
  return !hasEconomyData(gameData);
}

/** Informational banner for the first hours of a brand-new league, when poe.ninja has published no
 * economy data yet. Like showRateLimitNotice, it reuses the banner WITHOUT touching lastFetchError
 * (an empty new league is not a load failure). Only raised for the on-screen game. */
function showNewLeagueNotice(game) {
  if (game !== currentGame) return;
  const league = leagueDisplayName(game, currentLeague[game]);
  errorBanner.classList.add('info');   // heads-up, not an error — gold styling
  errorMessageEl.textContent = `No economy data for ${league} yet — normal right after a league launch. `
    + `Prices appear here once trading begins; the app keeps checking automatically.`;
  errorBanner.style.display = 'flex';
  newLeagueNoticeActive = true;
}

/** Retract the new-league notice once the league finally has data. Guarded so it never hides a
 * real error banner (only our own informational one). */
function clearNewLeagueNotice() {
  if (!newLeagueNoticeActive) return;
  newLeagueNoticeActive = false;
  errorBanner.style.display = 'none';
}

/** Re-sync the shared banner to the currently-viewed game+league — call after any switch that
 * changes what's on screen (game tab, league dropdown), otherwise the banner keeps showing the
 * PREVIOUS league's notice/error. Priority: a real fetch error wins; otherwise a confirmed-empty
 * new league shows the info notice; otherwise the banner is cleared. */
function reevaluateBanner() {
  dismissError();  // resets banner + newLeagueNoticeActive; a matching state is re-raised below
  if (lastFetchError[currentGame]) { showError(lastFetchError[currentGame], currentGame); return; }
  if (!fetching[currentGame] && leagueHasNoEconomyData(cachedData[currentGame] || {}, currentGame)) {
    showNewLeagueNotice(currentGame);
    return;
  }
  syncNewCategoryNotice();
}

/** Shows the same dismissable banner as showError, but for a refresh-rate-limit denial rather
 * than a fetch failure — deliberately does NOT touch lastFetchError, since updateStatus() reads
 * that to render "Failed to load"/"Couldn't load data" once the category has no items yet, and a
 * throttled refresh of an already-loaded category is not a load failure. */
function showRateLimitNotice(message) {
  errorBanner.classList.remove('info');
  newCategoryNoticeActive = false;
  errorMessageEl.textContent = message;
  errorBanner.style.display = 'flex';
}

errorDismissBtn.addEventListener('click', () => {
  acknowledgeNewCategories(); // only a user dismissal acknowledges (programmatic dismissError() does not)
  dismissError();
});

function updateStatus() {
  const gameData = cachedData[currentGame] || {};
  const entries = categoryEntries(gameData);
  const catCount = entries.length;
  const itemCount = entries.reduce((sum, [, entry]) => sum + (entry && Array.isArray(entry.items) ? entry.items.length : 0), 0);

  // aria-busy reflects whether the CURRENT game has a fetch in flight, for assistive tech. Set
  // here (every updateStatus() call, not just at fetch-start call sites) so it self-corrects
  // whenever status is refreshed, rather than needing every fetch call site to remember it.
  if (fetching[currentGame]) resultsContainer.setAttribute('aria-busy', 'true');
  else resultsContainer.removeAttribute('aria-busy');

  // Don't overwrite in-progress fetch messages — only update when not fetching
  if (!fetching[currentGame]) {
    if (catCount === 0) {
      if (lastFetchError[currentGame]) {
        // A real failure, not just "nothing fetched yet" — no spinner (nothing is happening),
        // and the status bar names the actual problem instead of looking permanently stuck on
        // "Fetching…" (see showError/dismissError for the accompanying banner).
        dataStatus.textContent = `Failed to load: ${lastFetchError[currentGame]}`;
        resultsContainer.innerHTML = `<div class="loading-overlay"><p>Couldn't load data — check your connection and try Refresh.</p></div>`;
      } else {
        dataStatus.textContent = 'No data loaded';
        resultsContainer.innerHTML = `<div class="loading-overlay"><div class="spinner"></div>Loading data from poe.ninja…</div>`;
      }
    } else if (itemCount === 0) {
      // Categories fetched but nothing priced — a brand-new league poe.ninja hasn't populated yet.
      // Say so plainly instead of "0 items cached", which reads like something broke.
      dataStatus.textContent = `No economy data for ${leagueDisplayName(currentGame, currentLeague[currentGame])} yet — new league, prices pending`;
    } else {
      const freshest = entries.reduce((max, [, entry]) => (entry && entry.fetchedAt > max ? entry.fetchedAt : max), 0);
      const ageLabel = freshest ? formatCacheAge(freshest) : '';
      dataStatus.textContent = `${ageLabel ? ageLabel + ' · ' : ''}${catCount} categories · ${itemCount} items cached`;
    }
  }
}

// ── Utilities ───────────────────────────────

function formatCategoryName(slug) {
  return slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function highlightText(text, query) {
  // Escape name and query the same way before matching, so the regex operates on already-escaped
  // text consistently — matching a raw query against escaped HTML can miss matches (query has `&`)
  // or splice <mark> in the middle of an entity (query has `<`/`>`).
  const escapedName = escapeHtml(text);
  const escapedQuery = escapeHtml(query);
  const regex = new RegExp(`(${escapeRegex(escapedQuery)})`, 'gi');
  return escapedName.replace(regex, '<mark>$1</mark>');
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatDuration(ms) {
  const hours = Math.floor(ms / (1000 * 60 * 60));
  if (hours >= 1) return `${hours}h`;
  const mins = Math.floor(ms / (1000 * 60));
  return `${mins}m`;
}

/** Live countdown label: "2h07m05s", "37m05s", "5s". Rounds up to the second so it never shows 0s early. */
function formatCountdown(ms) {
  const totalSecs = Math.ceil(ms / 1000);
  const hours = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hours >= 1) return `${hours}h${pad(mins)}m${pad(secs)}s`;
  if (mins >= 1) return `${mins}m${pad(secs)}s`;
  return `${secs}s`;
}

/** "updated Xm ago" / "updated just now" label for a category's fetchedAt timestamp. */
function formatAgo(fetchedAt) {
  if (!fetchedAt) return '';
  const elapsed = Date.now() - fetchedAt;
  if (elapsed < 60_000) return 'updated just now';
  const mins = Math.floor(elapsed / 60_000);
  if (mins < 60) return `updated ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return `updated ${hours}h ago`;
}

/** "Cached Xm ago" for the top status-bar summary — sibling to formatAgo (which prefixes
 * "updated" for per-category labels); kept separate since the two call sites want different
 * wording, not just different data. */
function formatCacheAge(fetchedAt) {
  if (!fetchedAt) return '';
  const elapsed = Date.now() - fetchedAt;
  if (elapsed < 60_000) return 'Cached just now';
  const mins = Math.floor(elapsed / 60_000);
  if (mins < 60) return `Cached ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return `Cached ${hours}h ago`;
}
