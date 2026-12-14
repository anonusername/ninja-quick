# ninja-quick — Features

What the app does today. The current build is **1.1.10**. Items marked
*(1.1.10)* are new in that release. For bug fixes, see [FIXES.md](FIXES.md). For the version-by-version
history, see [CHANGELOG.md](../CHANGELOG.md).

---

## Games and leagues

- **POE 1 / POE 2 switcher.** Tabs at the top switch everything to the selected game. POE 2 is the default,
  and your choice is remembered between launches.
- **League selector with auto-detection.** The current temp league is picked automatically from poe.ninja,
  so a new league needs no app update. If your saved league has been retired, the app falls back to the
  current one.
- **Active leagues** (Settings). Choose which game+league combinations keep updating in the background, so
  bandwidth isn't spent on leagues you don't play.
- **New-league handling.** Right after a league launches, poe.ninja has no prices yet. The app says so
  clearly instead of showing an endless spinner, and keeps checking until prices appear.

## Finding items

- **One search box for everything.** It searches every category at once: currency, uniques, gems, fragments,
  essences, runes, omens and more. Results appear 300 ms after you stop typing.
- **Matches base types**. "bracers" or "Engraved Bracers" finds every unique built on that base,
  and the base-type line is highlighted.
- **Typo-tolerant fallback.** When nothing matches exactly, you get "Similar matches" instead of an
  empty screen.
- **Recent searches bar.** Your recent searches sit as chips right under the search box, in every view.
  Each game keeps its own list, a chip you click moves to the front, and each game has its own show/hide
  toggle in Settings.
- **Search history dropdown and clear (×) button** on the search box.
- **Keyboard first.**
  - `Ctrl/Cmd+K` jumps to search, and so does `/` when you aren't typing elsewhere.
  - ArrowUp/Down move through results, and Enter opens the selected item on poe.ninja.
  - Sidebar rows can be reached with the keyboard.
- **The placeholder shows where you are.** The search box always names the category or group you're
  searching in.

## Sidebar and views

- **Category sidebar.** It mirrors poe.ninja's own economy navigation. It comes from a committed list for
  each game and is refreshed by a live check in the background, because leagues add and remove categories.
  Click a category to see its full list right away. A category with no data shows a ⟳ refresh icon on its
  row.
- **New-category notice.** When poe.ninja adds a category, a banner announces it and the sidebar tags it
  "new" for a week. If its prices can't be loaded, the banner says so.
- **Grouped categories.** All Uniques, All Gems, All Augments, Consumables, All Maps, All Atlas and other
  groups merge related categories into one sorted list, each with a single refresh button.
- **Search All/Favs.** This view merges every item in the league. With no search typed, it shows ★ Favorites
  above the full list.
- **Top Gainers/Losers view**. A dedicated sidebar entry that shows your ★ Favorites plus the
  league's top 50 7-day gainers and losers. "Show more" lists the rest, and typing filters within the view.
- **⚔ Mechanic Rewards** (POE 1 and POE 2). This answers "which endgame mechanic is worth farming?".
  - **Coverage.** POE 1 has about 23 mechanics, including Betrayal and Covens. POE 2 has about 10, including
    the Vaal Temple. For each one, the view lists its tradeable consumables and its boss-locked or
    encounter-locked uniques, tagged with where they drop.
  - **Ranking.** Mechanics are ranked by the value of their most expensive locked drop. This is a
    market-price heuristic: poe.ninja publishes no drop rates, and the view says so.
  - **Controls.** Pick mechanics with checkboxes (plus Select all / Select none). You can merge everything
    into one list where each row is tagged with its mechanic, sort by value, or use "Consumables only".
  - **POE 2 tablets.** POE 2 reads the Precursor Tablets on the market to mark which map mechanics are live
    this league ("🪧 in maps"), and flags tablets it has no data for.
  - **No extra traffic.** All of this runs on data that's already cached, so it makes no extra requests.
  - **Self-filling league entries.** PoE 2's "Conquerors (Army / Castles)" entry waits for poe.ninja to
    price the league's Bloodvials and Forgemark materials, then lists them automatically (tagged
    "auto-matched").

## Prices and item rows

- **Sort by real value**. Prices in different currencies, for example Exalted unique armours and
  Divine weapons, are converted with the league's current exchange rate before sorting. A price sort applied
  in one category applies everywhere.
- **Display currency.** Choose Divine, Exalted, Chaos or Auto. Auto picks whichever unit keeps the number
  readable.
- **Price in other currencies on hover**. Hover a price to see its Divine, Exalted and Chaos
  equivalents.
- **Exchange-rate ticker.** A header strip shows 1 Divine in the base currency (POE 2: Exalted, POE 1: Chaos),
  with its trend.
- **Top Gainers/Losers.** In their own sidebar view (see above): the biggest 7-day risers and fallers across the league. A value
  floor stops cheap items' wild percentage swings from taking over the list.
- **"new" badge**. Shown on a change % that rests on fewer than 3 days of history, so day-one
  swings read as what they are.
- **Hide thinly-listed items** *(Settings, off by default)*.
  - **What it hides:** items with fewer than 5 listings, or zero traded volume. They're hidden from browse
    lists and Top Gainers/Losers, and a note shows how many were hidden.
  - **What it never hides:** typed searches, favorites and Mechanic Rewards always show everything.
  - **When it's off:** thin prices are dimmed instead.
- **What each row shows:** the item name, its base type on a second line, a 7-day sparkline, the price, the
  change %, and these signals and actions:
  - **Liquidity dot:** relative volume or listing count, with the exact number in its tooltip.
  - **Gain/loss since favorited:** ▲/▼ for pinned items.
  - **Actions:** ★ favorite, 🔔 price alert, ⧉ copy name, and ⇄ open on the official trade site.
  - **Click the row** to open that exact item's own page on poe.ninja, with its full price history *(1.1.10)*.
- **Variant tags** *(1.1.10)*. Items that share a name show a small tag telling them apart: Precursor Tablet
  Normal/Magic/Rare, gem level/quality ("21/23c"), 5L/6L, map tier, Foulborn mods. Search matches the tag.
- **Item tooltips.** Hover the name to see a PoE-style description: base type, level requirement, mods and
  flavor text. This works for uniques, gems and currency-type items.

## Favorites and alerts

- **Favorites.** Star any item to pin it. Favorites appear at the top of Search All/Favs, Top Gainers/Losers
  and the home overview, and the categories holding them are fetched first and re-fetched when you open
  those views. A favorite that isn't loaded yet, or isn't priced this league, shows as a greyed row instead
  of disappearing. Favorites and alerts follow the exact variant you starred *(1.1.10)*.
- **Price alerts.** Get a native OS notification when an item crosses a price you set.
- **Manage Alerts** (Settings). Every alert across both games in one list, with arm/disarm, remove, and bulk
  enable/disable.

## Look and layout

- **Themes.** Ledger is the default, with several more including Mirror of Kalandra. Each game has its own
  accent color.
- **Aligned columns.** The item list is a real grid: columns line up across rows, and item names are never
  cut off; the list scrolls sideways instead. A Settings toggle moves the data columns to the left or right.
- **Compact density** toggle, **UI scale** from 80% to 150%, and **shimmer skeletons** while loading.
- **Status line and banner.** These keep "no data yet", "failed to load", "showing cached data (age)" and
  "new league, no prices yet" distinct.

## App behaviour

- **Background refresh.** Data comes from poe.ninja's JSON API and is cached locally. Refreshes are spread
  over about an hour to be polite to poe.ninja, run every 12 hours by default, and fetch your favorites'
  categories first. The status bar counts down to the next refresh to the second *(1.1.10)*, and if the app
  was closed longer than the interval it refreshes right after startup *(1.1.10)*.
- **Protected cache.** A rate-limited (empty) response from poe.ninja never wipes prices or exchange rates
  the app already has. Missing exchange rates are rebuilt from cached currency prices.
- **System tray and global hotkey.** The app lives in the tray. An optional `Ctrl/Cmd+Shift+Space` shows
  and hides it.
- **Auto-update.** The app checks GitHub Releases at startup and every 4 hours, and installs on restart
  (Windows and Linux).
- **What's new on update**.
  - The update notice has a "What's new" button listing everything in the new version, plus every version
    you skipped.
  - The first launch after updating shows the notes once.
  - On macOS, which is unsigned and can't auto-install, you get the notes plus a Download button.
- **Web request debug window** (Settings). Live-lists every HTTP request the app makes, with a filter and
  tail-follow scrolling.
- **Settings reset.** Reset alerts, the cache or other settings individually, or reset everything.
  Destructive resets ask for confirmation.
- **About** (Help → About). Shows the running version.

## Platforms

Windows (installer and portable exe), macOS (dmg and zip, Intel and Apple Silicon) and Linux (AppImage
and .deb). The builds aren't code-signed, so each OS warns on first run; see the README.
