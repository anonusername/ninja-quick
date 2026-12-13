# ninja-quick — Fixes

Every bug fix shipped so far, newest first. Features are listed in [FEATURES.md](FEATURES.md), and the
full history is in [CHANGELOG.md](../CHANGELOG.md).

---

## Unreleased (next release)

- **Security hardening.** A category name scraped from poe.ninja could, in theory, inject markup into
  the results header; it is now escaped. Scraped category/league names are validated, both windows
  have a strict Content-Security-Policy and block navigation away from the app, and the main process
  rejects unknown game keys before building cache file paths.

## 1.1.9 — 2026-12-12

- **Sort by price was wrong across currencies.** Sorting compared raw numbers and ignored the unit, so
  "2706 Exalted" (about 48 Divine) ranked above "200 Divine". Prices are now converted with the league's
  current exchange rate before sorting. This applies to every category, group and Search All list.
- **Exchange rates could be wiped.** A rate-limited poe.ninja response saved an empty rate table over a good
  one, which broke conversions and emptied Top Gainers/Losers.
  - An empty or unknown table is never saved over a good one.
  - A missing table is rebuilt from the cached Divine, Exalted and Chaos Orb prices, so affected caches repair
    themselves.
- **Top Gainers/Losers disappeared.** They only showed on the startup overview, and clicking Search All/Favs
  hid them. They now have their own Top Gainers/Losers view, and no longer show on Search All/Favs or the
  overview.
- **Sorting before rates loaded.** If no exchange rates were available yet, sorting silently stopped working.
  It now falls back to the raw price until rates arrive.
- **Search only matched item names.** Searching by base type ("bracers") found almost nothing. It now
  matches base types too.
- **"new" badge shown on unchanged items.** Removed from rows with a 0% change.
- **"thinly-listed hidden" note shown twice** on Search All/Favs. It now appears once.
- **Mechanic Rewards data:** the Shattered Triskelion and The Triskelion Reforged are listed under
  **Expedition** (they're its pinnacle key).
- **The "What's new" window didn't fit long notes.** It now scrolls, wraps long lines and keeps its buttons
  visible.
- **"What's new" missed most changes.** It now includes the whole release, plus every version you skipped.
- **About → "View on GitHub" did nothing.** The app's GitHub page is now allowed as an external link.
- **New league items had no hover tooltip.** The description collector stopped working when poe.ninja
  changed how its site stores item ids. It's fixed, and descriptions were refreshed for Covens and
  Conquerors.
- **Old GitHub releases had no notes.** Each release now carries its CHANGELOG section, so "What's new"
  can show every version you skipped.

## 1.1.8 — 2026-12-11

- **Cached prices blanked by a throttled refresh.** An empty response from a rate-limited refresh replaced
  a category's prices. The app now keeps the data it already had.
- **Favorites hammered poe.ninja.** Re-fetching favorites ran on every background-progress redraw. It now
  runs only when you click Search All/Favs, switch games, or start the app.
- **Favorites vanished** when their category wasn't loaded or wasn't priced this league. They now show as
  greyed "loading…" / "not priced" rows.
- **Recent searches leaked between games** when switching with a search still typed. Each game now keeps
  its own list.

## 1.1.7 — 2026-07-24

- **Endless loading spinner on a brand-new league.** A league with no prices yet now shows a clear "no
  economy data yet" message.
- **An empty new league never picked up prices.** It could be skipped indefinitely; it's now re-checked on
  every launch and background refresh.

## 1.1.6 — 2026-07-19

- **Clicking an item didn't filter to it on poe.ninja.** The link used the wrong query parameter, so it
  landed on the category but not on the item.
- **A retired saved league loaded an empty view.** It now falls back to the current league.

## 1.1.5 — 2026-07-17

- **Long item names were cut off.** The name column now fits the longest name, and the list scrolls sideways
  instead of truncating.

## 1.1.2 — 2026-07-13

- **Mechanic Rewards sidebar entry looked out of place** as a full-width bar. It's now a box matching the
  other entries.

## 1.0.13 — 2026-07-05

- **Item tooltips popped up from the whole row.** They now appear only when you hover the item name.
- **Omens, Catalysts, Abyssal Bones and Liquid Emotions had no item descriptions.**
- **A literal `\n` appeared in some descriptions**, for example Hinekora's Lock.
- **An alert bell could look active when it wasn't.** It's now a real outline icon when off and a filled
  icon when on.

## 1.0.11 — 2026-07-05

- **The "Auto" currency display showed unreadable fractions** such as "0.00095 Divine". It now picks the
  first of Divine, Exalted and Chaos that reads as at least 1.

## 1.0.10 — 2026-07-04

Eight fixes from a code review:
- the alert bell now reflects a disabled alert;
- the confirm dialog's key listener leak is fixed;
- clearing the cache no longer races a running fetch;
- theme validation is safer;
- price alerts no longer share a color with currency under the Classic theme;
- theme colors are no longer duplicated in two places;
- new settings can't be forgotten by "Reset other settings";
- an unused style is removed.

## 1.0.9 — 2026-07-04

- **A deprecation warning from a dependency** (`lodash.isequal`) is gone.

## 1.0.8 — 2026-07-04

- **Five POE 2 categories were stuck at 0 items:** Abyssal Bones, Omens, Liquid Emotions, Catalysts and
  Unique Relics. poe.ninja uses old league codenames for them, which the app now knows.

## 1.0.1 – 1.0.7 — 2026-07-03 to 2026-07-04 (build and release pipeline)

- **1.0.7:** build warnings caused by an outdated Node version in CI.
- **1.0.6:** CI deprecation warnings, and stale dependency warnings during install.
- **1.0.4 / 1.0.5:** releases were published as drafts that needed a manual click.
- **1.0.3:** the Linux `.deb` package failed to build.
- **1.0.2:** the CI test job aborted because of Electron's sandbox.
- **1.0.1:** the release workflow lacked permission to publish.
