# Mechanic Rewards (POE1 + POE2)

Detail split out of [AGENTS.md](../../AGENTS.md), which holds the rules and the index. Read this when your task touches this area.

## Mechanic Rewards (POE1 + POE2)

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
