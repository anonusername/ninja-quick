# Research: Path of Exile 1 & 2 item filters

**Status:** research only. This is a feasibility record and does not design a feature.
**Retrieved:** 2026-12-12. **Game versions at retrieval:** PoE1 3.30 "Covens of Umbra" (hotfix 3.30.0f, client
3.30.0.9.2); PoE2 **1.0 Full Release** (launched 2026-12-11, league "Conquerors of Wraeclast", client 1.0.0.2.8).
Note that **PoE2 is out of Early Access**.

**Labels:** **[official]** comes from a GGG page, API or patch note. **[community]** comes from a widely used
third-party repo or tool, or from something we inspected ourselves. **[unverified]** comes from a single weak
source or is an inference. Filter syntax changes between patches, so re-verify anything here before building on it.

---

## 1. Summary

- **One official spec covers both games:** <https://www.pathofexile.com/item-filter/about> [official]. It is
  undated and **not exhaustive**: PoE1's `HasCruciblePassiveTree` is missing from it but works in the live
  NeverSink filter.
- **Unknown names are fatal.** A `BaseType` that the current client doesn't know stops the **whole filter**
  from loading. A generator must therefore use only names valid for the current patch, and each patch renames
  and removes items (PoE2 1.0 removed about 92).
- **The app can only write local files today.** GGG's developer API has item-filter endpoints that work for
  both games (`realm=poe2`), but **new app registration is closed**. A `.filter` file written into the
  game's Documents folder is the only route.
- **Valid names come from the RePoE data exports** (rebuilt automatically for each client build) together with
  NeverSink's MIT-licensed filters (proof of what parses today).
- **poe.ninja fits PoE2 well:** every cached PoE2 exchange row name is an exact BaseType, and every unique has a
  valid base. **PoE1 is harder:** several poe.ninja categories are not base types, and our normaliser
  discards the variant data (links, Foulborn and similar) needed to tier uniques.
- **Prior art exists:** POE2-Filter-Sync re-tiers NeverSink's PoE2 filter from poe.ninja every 3 h, and
  FilterBlade re-tiers PoE1 from poe.ninja every ~4 h.

---

## 2. Filter format

### 2.1 Blocks and matching (both games) [official, /item-filter/about]

| Block | Meaning |
|---|---|
| `Show` | Show matching items |
| `Hide` | Hide them. Normal filters only |
| `Minimal` | Shrunk label. Ruthless filters only, and PoE2 has no Ruthless mode [unverified] |
| `Continue` | Keep evaluating later blocks after this one matches |
| `Import "file" [Optional]` | Include another filter; `Optional` skips a missing file. PoE2 support is [unverified] |

- A block matches only when **all** of its conditions match.
- The **first matching block wins** unless it has `Continue`.
- How actions merge across `Continue` blocks is not specified [unverified].

**Operators** [official]: `=`, `!`/`!=`, `<`, `<=`, `>`, `>=`, `==` (exact).
- Leaving the operator out behaves as equal/in-list, e.g. `Rarity Normal Magic Rare` [community].
- A count prefix works for mods, e.g. `HasExplicitMod >=1 "Hellion's"` [community].

**Exact vs substring:**
- Without `==`, `BaseType` and `Class` match **substrings**: `Class "One Hand"` matches every one-hand class.
- `==` was added in PoE1 3.8.1d: "BaseType == "The Demon" will show The Demon Divination Card but will not show
  The Demoness" (<https://www.pathofexile.com/forum/view-thread/2654584>) [official].
- 3.27.0c fixed a bug where `==` was treated as substring (<https://www.pathofexile.com/forum/view-thread/3797333>)
  [official text, quoted].

**Errors:**
- Unknown BaseType:
  - PoE1: `Line189: Unable to parse for BaseType rule: No base types Found exactly matching "Abyssal Signet"`
    (<https://www.pathofexile.com/forum/view-thread/3920961>).
  - PoE2: `Line 530: … No base types found exactly matching "Expert Alter Robe"`
    (<https://www.pathofexile.com/forum/view-thread/3742010>). That report also says **the website validator
    passed a filter the client rejected** [player reports on the official forum].
- Behaviour for an unknown `Class` or keyword is untested [unverified]; assume it also fails the load.
- Keywords are case-sensitive [unverified].

**Encoding and size:**
- NeverSink PoE1 is plain ASCII with CRLF line endings and no BOM [community, inspected].
- Non-ASCII base names exist, e.g. `Maelström Staff`. Whether the game wants UTF-8, with or without a BOM, is
  [unverified].
- No official size limit is published. A 2021 test found 500k characters / 12k lines, but the current
  NeverSink filter is 545 KB / 11k lines, so that cap looks stale [unverified].

### 2.2 Conditions [official list, /item-filter/about]

- **Boolean:** AlternateQuality, AlwaysShow, AnyEnchantment, BlightedMap, Corrupted, ElderItem, ElderMap,
  Exceptional, Fated, Foulborn, FracturedItem, HasImplicitMod, HasVaalUniqueMod, Identified, Imbued, IsVaalUnique,
  MirageMap, Mirrored, Replica, Scourged, ShapedMap, ShaperItem, SynthesisedItem, TwiceCorrupted,
  UberBlightedMap, Vestigial, ZanaMemory.
- **Numeric:** AreaLevel, BaseArmour, BaseDefencePercentile, BaseEnergyShield, BaseEvasion, BaseWard,
  CorruptedMods, DropLevel, EnchantmentPassiveNum, GemLevel, Height, ItemLevel, LinkedSockets, MapTier,
  MemoryStrands, Quality, StackSize, UnidentifiedItemTier, WaystoneTier, Width.
- **Tiers 1–6:** HasEaterOfWorldsImplicit and HasSearingExarchImplicit.
- **Number plus names:** HasEnchantment, HasExplicitMod, Sockets, SocketGroup. Socket colours are R G B A D W.
- **Names:** ArchnemesisMod, BaseType, Class, EnchantmentPassiveNode, TransfiguredGem.
- **Enum:** HasInfluence (Shaper/Elder/Crusader/Hunter/Redeemer/Warlord/None) and Rarity
  (Normal/Magic/Rare/Unique).
- **Missing from the page but live:** `HasCruciblePassiveTree` (PoE1, used by NeverSink 8.21.2) [community].

### 2.3 Actions [official]

| Action | Parameters |
|---|---|
| `SetFontSize` | 1–45 |
| `SetTextColor` / `SetBorderColor` / `SetBackgroundColor` | R G B [A], each 0–255 |
| `PlayAlertSound` / `PlayAlertSoundPositional` | id 1–16, volume 0–300, or `None` |
| `CustomAlertSound` / `CustomAlertSoundOptional` | "file" (`;` separates a random set), volume. PoE2 support is [community/unverified] |
| `DisableDropSound` / `EnableDropSound` (+ `…IfAlertSound`) | none. NeverSink PoE2 writes `DisableDropSound True` |
| `MinimapIcon` | size 0–2, colour, shape, or `-1` to disable |
| `PlayEffect` | colour [Temp], or `None` |

- **Colours:** Red Green Blue Brown White Yellow Cyan Grey Orange Pink Purple.
- **Shapes:** Circle Diamond Hexagon Square Star Triangle Cross Moon Raindrop Kite Pentagon UpsideDownHouse.

### 2.4 PoE1 vs PoE2

| Area | PoE1 3.30 | PoE2 1.0 | Source |
|---|---|---|---|
| Spec | /item-filter/about | the same page, with 4 conditions tagged "PoE2-only" | [official] |
| PoE2-only conditions | — | `WaystoneTier`, `AlwaysShow`, `HasVaalUniqueMod`, `IsVaalUnique` | about page; forum 3884730 [official] |
| `UnidentifiedItemTier` | listed, and 3.30 adds item tiers. That this condition maps to them is [unverified] | added in 0.2.0h and heavily used (68 rules in NeverSink) | forum 3781189 [official] |
| Maps | `MapTier`, Class "Maps" | `WaystoneTier`, Class "Waystones" | [official]/[community] |
| Sockets | `Sockets >= 5GGG`, `LinkedSockets`, `SocketGroup` with colours | rune sockets as a bare number (`Sockets >= 3`). Links and colours appear unused, and whether they would even load is [unverified] | [official]/[community] |
| Influence and old-league booleans | valid | unused by NeverSink PoE2; whether they parse or fail is unknown | [unverified] |
| `Continue` | yes | yes (39 uses) | [community] |
| `Import` / `CustomAlertSound` | yes | probably | [unverified] |
| Ruthless / `Minimal` | yes | no Ruthless mode | [unverified] |
| Class renames | — | Socketable → **Augment** (0.4; covers runes **and** soul cores). Shield → **Tower Shields / Crest Shields / Targes** (1.0) | forum 3884730; 1.0 filter post [official] |
| Classes unique to PoE2 | — | Augment, Bucklers, Coin, Crest Shields, Crossbows, Expedition Logbook (singular), Foci, Omen (singular), Pinnacle Keys, Quarterstaves, Spears, Tablet, Talismans, Targes, Tower Shields, Traps, Waystones | NeverSink 1.0.0a classes compared against RePoE PoE1 [community, computed] |

**All 48 classes in NeverSink PoE2 1.0.0a:** Amulets, Augment, Belts, Body Armours, Boots, Bows, Bucklers, Charms,
Coin, Crest Shields, Crossbows, Daggers, Expedition Logbook, Fishing Rods, Foci, Gloves, Helmets, Incubators,
Instance Local Items, Jewels, Life Flasks, Mana Flasks, Map Fragments, Omen, One Hand Maces, One Hand Swords,
Pinnacle Keys, Quarterstaves, Quest Items, Quivers, Rings, Sceptres, Skill Gems, Spears, Stackable Currency, Staves,
Support Gems, Tablet, Talismans, Targes, Tower Shields, Traps, Two Hand Maces, Two Hand Swords, Vault Keys, Wands,
Waystones, Wombgifts [community].

### 2.5 Per-patch item changes

**PoE2:** GGG posts "Item Filter Information" 1–2 days before each patch. The posts cover new, renamed and
removed items and class changes. This is the official signal of what breaks.
- 0.3 (forum 3828542), 0.4 (3884730, new keywords), 0.5 (3933291; e.g. "X Precursor Tablet" → "X Tablet").
- 1.0: <https://pathofexile2.com/news/1420> (JS-rendered; read via the pathofexile.gg mirror). Shield split,
  ~54 renames, ~92 removals, **no new keywords** [official].
- An item's class can change *after* the post: Thaumaturgic Flux moved from Augment to Stackable Currency.

**PoE1 3.30** [official]:
- No filter-syntax changes in the 3.30 patch notes (forum 4013680).
- New item types: Threads (Scarabs removed), Viscera, Soul Cores, Royal Visage, Allflame Embers, and Mycelium Core.

---

## 3. Delivery

| | PoE1 | PoE2 |
|---|---|---|
| Windows | `%USERPROFILE%\Documents\My Games\Path of Exile\` [community, long-standing] | `%USERPROFILE%\Documents\My Games\Path of Exile 2\`. Not the `onlinefilters` subfolder; may be under `OneDrive\Documents` [community] |
| Linux (Steam/Proton) | `…/steamapps/compatdata/238960/pfx/drive_c/users/steamuser/(My )Documents/My Games/Path of Exile/` [unverified] | `…/compatdata/2694490/pfx/drive_c/users/steamuser/My Documents/My Games/Path of Exile 2` (NeverSink README) [community] |
| macOS | `~/Library/Application Support/Path of Exile/Preferences/Item Filters` [unverified] | native Mac client is new in 1.0 (forum 4022317); path **unknown** |

This machine has five PoE2 filters (Dec 2024 to Jan 2025) in the PoE2 folder and none in the PoE1 folder.
They are early-EA filters, so the 1.0 renames make them likely stale.

**Selecting and reloading:**
- Pick the filter in Options → Game/UI → the item filter dropdown. Menu naming differs between sources [community].
- The game does **not hot-reload** a changed file. Use the Reload button next to the dropdown, or
  `/itemfilter <name>`; `/reloaditemfilter` is documented for PoE1 and unconfirmed for PoE2 [community/unverified].

**Online (account) filters:**
- Supported for both games, and the official ladder
  (<https://www.pathofexile.com/item-filter/ladder/follower>) has PoE1 / PoE1 Ruthless / PoE2.
- Followed filters update when the author publishes, usually picked up on client restart [official/community].
- Followed filters can't be edited locally. Consoles can use online filters only.

---

## 4. GGG developer API

Sources: <https://www.pathofexile.com/developer/docs>, `/docs/authorization` and `/docs/reference#itemfilters` [official].

- **Endpoints** (base `https://api.pathofexile.com`):
  - `GET /item-filter` lists the account's filters (without text).
  - `GET /item-filter/<id>` returns one filter, with its text.
  - `POST /item-filter[?validate=true]` creates a filter. Body: `filter_name, realm, description, version,
    type (Normal|Ruthless), public, filter`.
  - `POST /item-filter/<id>[?validate=true]` is a partial update. A public filter can never be made private
    again. A 202 response means more processing is needed, with an `error` object.
  - `validate=true` checks "against the current game version" and returns `validation{valid, version,
    validated}`. A player report says the client can still reject a filter that passed (§2.1).
- **Realm:** `pc | xbox | sony | poe2`. **One API covers both games.**
- **Auth:** scope `account:item_filter`.
  - Desktop apps must be **public clients**, using Authorization Code + PKCE (S256) with a loopback redirect.
  - Public-client tokens last 10 h (access) and 7 d (refresh).
  - Public clients can't use `service:*` scopes.
- **Leagues API:** `GET /league` needs `service:leagues`, which requires a **confidential** client, so a
  desktop app can't call it.
- **Registration is closed:** "We are currently unable to process new applications." This is a blocker for
  any sync or upload feature. One agent read it once, so re-check it before planning around it.
- **Rate limits:** dynamic, reported in the `X-Rate-Limit-*` headers and `Retry-After`. Frequent overruns get
  the app revoked.
- **Policy:**
  - Required User-Agent: `OAuth {clientId}/{version} (contact: …)`.
  - Required disclaimer: "This product isn't affiliated with or endorsed by Grinding Gear Games in any way."
  - No commercial use of GGG IP.
  - Executables are "permitted but discouraged".
  - Apps that "interact with the game or its files" breach the ToS. **No ruling says whether writing a
    `.filter` into Documents counts.** NeverSink, FilterBlade and POE2-Filter-Sync all do it openly, so in
    practice it is tolerated [unverified].

---

## 5. Per-league data sources

| Source | Gives | Access | Licence | Cadence | Label |
|---|---|---|---|---|---|
| **RePoE fork, PoE1:** <https://repoe-fork.github.io/> (`base_items.json`, `item_classes.json`) | every base type (`name`, `item_class`, `release_state`, `drop_level`, `tags`) and the filter **Class** display names | static JSON over HTTPS, no auth (base_items ≈ 8 MB) | exporter MIT; data © GGG | per client build (3.30 merged 2026-11-19) | [community] |
| **RePoE fork, PoE2:** <https://repoe-fork.github.io/poe2/> (repo `repoe-fork/poe2`, `version.txt`) | the same for PoE2 | same | same | auto-export per build ("Export 1.0.0.2.8", same day) | [community] |
| **NeverSink-Filter** (PoE1) <https://github.com/NeverSinkDev/NeverSink-Filter> | 7 strictness filters with `$type->… $tier->…` markers | raw `.filter` | **MIT** | 4–6 h before league start, then every few weeks (8.21.0a 11-13, 8.21.1 11-19, 8.21.2 11-30) | [community] |
| **NeverSink-Filter-for-PoE2** <https://github.com/NeverSinkDev/NeverSink-Filter-for-PoE2> | the same for PoE2 (v1.0.0a, 2026-12-11) | raw `.filter` | **MIT** | the same; economy pass +7–14 days after start | [community] |
| **FilterBlade-Public-Assets** <https://github.com/NeverSinkDev/FilterBlade-Public-Assets> (`FbPoe1Configs/`, `FbPoe2Configs/`) | `BaseTypes.csv`: **the curated valid-name list FilterBlade itself uses**. Columns: `Class, BaseType, DropLevel, Rarity, Height, Width, …, SubGroup, Game:*` stats/implicits. Also `Mods.csv`, the `.options` customizer files and `bonusItemInfo.json` | raw files on GitHub, no auth | **MIT** ("You can use this data however you wish", credit requested) | auto-synced from FilterBlade's private repo (PoE2 CSV last synced 2026-12-12 "more bases"; PoE1 2026-11-19 "new orbs") | [community, tested] |
| **pathofexile-dat / poe-dat-viewer** <https://github.com/SnosMe/poe-dat-viewer> | `BaseItemTypes` / `ItemClasses` read directly from GGG's patch CDN | npm CLI | no licence file | available the moment a patch ships | [community] |
| **dat-schema** <https://github.com/poe-tool-dev/dat-schema> | column schema for .dat tables | GraphQL SDL | MIT | follows patches | [community] |
| **latest-patch-version** <https://github.com/poe-tool-dev/latest-patch-version> | `latest.txt`, the current PoE1 client version | raw text | has LICENSE | automatic | [community] |
| **poe2db.tw** | browsable item and class lists | website, no export or API | none stated | per patch | [community]; manual cross-checks only |
| **poewiki / poe2wiki** | — | Cloudflare-gated (see AGENTS.md); not used | — | — | — |
| **Official GGG item data** | **none**: there is no items or bases endpoint | — | — | — | [official, absence] |

**Checks we ran** [community, tested]:
- All 63 Class names and all 2,398 `BaseType ==` names in NeverSink PoE1 8.21.2 exist in RePoE's current PoE1
  export, with **zero missing**.
- **Caveat for PoE2:** RePoE's PoE2 export still contains about 270+ PoE1 leftover bases marked "released"
  (Heist, Incubators, Claws, Pantheon, and so on). An export alone is **not** a valid PoE2 name list.
  Intersect it with NeverSink's names or with poe.ninja rows.
- **FilterBlade's `BaseTypes.csv` solves that.**
  - PoE2: 1,733 bases in 51 classes, **no PoE1 leftover classes**, and every `BaseType ==` name in NeverSink PoE2
    1.0.0a is present. 1,031 of 1,075 cached poe.ninja PoE2 rows match by name or base.
  - PoE1: 3,278 bases in 67 classes, with every NeverSink 8.21.2 exact name present.
  - Of the sources found, it's the closest to a ready-made, per-patch, filter-valid name list.

**Detecting a new league or patch:**
1. Leagues:
   - PoE1: `https://www.pathofexile.com/api/trade/data/leagues`. PoE2: `https://www.pathofexile.com/api/trade2/data/leagues`.
   - Legacy PoE1: `https://api.pathofexile.com/leagues?type=main` (includes `startAt`/`endAt`).
   - All three work **without auth** but are **undocumented** [official host, undocumented].
2. ninja-quick's existing poe.ninja league detection (`detectLeagues`) already covers this, with no new traffic.
3. Patches: watch for a change to RePoE's `version.txt` or `latest-patch-version`, a new NeverSink commit, or
   GGG's "Item Filter Information" post.

---

## 6. Fit with ninja-quick (offline check against the local cache)

The check intersected the cached poe.ninja rows with RePoE base names and the current NeverSink filters'
`BaseType` strings. It made no network calls.
- Inputs:
  - `poe2_conquerorsofwraeclast_economy.json` against RePoE PoE2 and NeverSink PoE2 1.0.0a SEMI-STRICT.
  - `poe1_standard_economy.json` against RePoE PoE1 and NeverSink PoE1 8.21.2 REGULAR.
- The Covens cache is sparse (107 rows), so Standard stood in for PoE1.

**PoE2 fits cleanly:**
- **Exchange categories:** every row name is an exact RePoE BaseType (currency 46/46, essences 81/81,
  runes 126/126, omens 35/35, soul cores 42/42, tablets 23/23, catalysts, idols, verisium, and so on).
  NeverSink already lists almost all of them, so `BaseType == "<poe.ninja name>"` works directly.
  - Uncut gems (0 in NeverSink) are matched by substring and `GemLevel` there.
- **Uniques:** all 481 cached unique rows carry a `baseType` that exists in RePoE.

**PoE1 is partial:**
- **Map directly:** currency, divination cards, essences, fossils, oils, fragments, tattoos, runegrafts and
  wombgifts.
- **Not base types:** beasts, cluster jewels, forbidden jewels, blighted / blight-ravaged / Valdo maps, shrine
  belts and djinn coins. They need other conditions (`EnchantmentPassiveNode`, `BlightedMap`, …) or can't be
  filtered by name at all.
- **Partly matching:** skill and imbued gems, maps and astrolabes.
- **Scarabs** are in Standard but removed from 3.30 drops (Threads replaced them).

**Uniques can only be tiered by base, in both games** [inference from the condition list]:
- A filter has **no unique-name condition**. It can only say `Rarity Unique` + `BaseType`.
- So when several uniques share a base, the filter has to tier that base by one of its uniques, e.g. the most
  valuable or a safe floor. POE2-Filter-Sync uses the most valuable non-corrupted unique on the base with ≥5
  listings.
- How often uniques share a base:
  - PoE2: 72 of 80 cached accessory rows share a base with another unique; weapons only 11 of 116.
  - PoE1 Standard: 661 of 704 weapon rows share a base.

**Our cache is missing variant data:**
- PoE1 stash rows repeat a name with very different prices. For example, `Foulborn Null's Inclination` appears
  9 times, from 0.01 to 1619 Divine.
- poe.ninja separates those rows by links or variant, but `lib/ninja-api.js` `normalizeRow` keeps only
  `id, name, value, …, description` and **drops those fields**.
- Any PoE1 unique tiering would need the raw variant/links fields, and filters can only partly express them
  (`LinkedSockets`, `Foulborn`, `Corrupted`).

**Data already in the app:**
- League detection, the per-league cached price tables, `normalizedAmount` + `effectiveRates` for
  cross-currency comparison, and `description.baseType` for uniques.
- A filter feature would therefore need **no new poe.ninja traffic** for prices. It would need a
  valid-name source per patch (RePoE or NeverSink).

---

## 7. Prior art: economy-tiered filters

**Where FilterBlade points for documentation** (checked 2026-12-12):
- filterblade.xyz links no syntax reference and does not link GGG's `/item-filter/about`.
- Its help links are the FAQ (<https://www.filterblade.xyz/FAQ>, JS-rendered, little readable content), Discord
  (<https://discord.gg/zFEx92a>), a YouTube video on modules, and the GitHub repo
  **FilterBlade-Public-Assets**.
- That repo documents FilterBlade's *own* formats, not GGG's:
  - `README_OptionFile.md`: the `.options` customizer language. `QuickUI(...)` binds UI controls to filter
    blocks by NeverSink's `$type->X $tier->Y` tags.
  - `README.md`: the `bonusItemInfo.json` format.
- The option-file docs also confirm how NeverSink's filters are built:
  - **full tier lists must match every base**, so unmatched items fall through to a pink "error" rule;
  - rules are identified by `type;tier`.


- **NeverSink + FilterBlade:**
  - PoE1 economy tiers (uniques, currency, div cards, fragments, …) come from **poe.ninja** and refresh
    every **~4 h** (the FAQ also says 6 h; it's JS-rendered and wasn't read directly) [community].
  - Ladder-followed NeverSink filters are the economy versions and auto-update.
  - Local auto-update needs the Patreon "Auto-Updater".
  - The tiering tools (FilterPolishZ, "Exo") are private.
  - The PoE2 price source is **not published** [unverified].
- **POE2-Filter-Sync** (<https://github.com/peterdorsi/POE2-Filter-Sync>, Rust/Tauri tray app, licence not stated) is
  the closest match to a ninja-quick feature.
  - It re-tiers NeverSink's PoE2 filter from poe.ninja's `exchange` and `stash` overview endpoints, the same
    endpoints we use.
  - It syncs every 3 h by default, at most once an hour, and uses ETags.
  - Safeguards:
    - hysteresis: a 15 % margin, or two syncs, before an item changes tier;
    - at most 2 tier moves per sync, and S/A never drops below C;
    - uniques are tiered by the most valuable non-corrupted unique on each base with ≥5 listings;
    - **nothing is written if any category fails**.
  - It writes local files (keeping 20 backups) and doesn't use the account API. The user reloads in game.
- **poe2filter.com:**
  - Currency tiers come from the in-game Currency Exchange every 4 h, and uniques from trade-site prices daily.
  - It syncs to the account via OAuth PKCE.
  - Closed source.
- **Small open-source generators** (PoE1/PoE2): timneve/poe-filter-generator, nightsquall/poe-filter-updater,
  KenSnyderCode/Path-of-Filter (MIT, daily), tapafe/poeTools (MIT), jorgenswiderski/poe_filter_unique_generator.
  - The common pattern: poe.ninja prices → value thresholds → rewrite `BaseType ==` lists inside a template
    filter → write a local `.filter`.
- **Template approach:** NeverSink's `# $type->currency $tier->t1exalted` markers on each block make it
  possible to re-tier by rewriting BaseType lists. The MIT licence permits redistribution with attribution.

---

## 8. Open questions

1. Does an unknown **Class** or **keyword** (e.g. PoE1-only `LinkedSockets` or `HasInfluence` in a PoE2 filter)
   hard-fail the load like an unknown BaseType does? Only an in-game test can answer this.
2. `Import` and `CustomAlertSound` in PoE2, and whether either works in online filters.
3. Does `/reloaditemfilter` work in PoE2? What are the macOS filter paths, especially for the new PoE2 Mac client?
4. Does writing `.filter` files count as "interacting with game files" under GGG's terms? It is tolerated in
   practice, but there is no ruling.
5. When will GGG reopen app registration, needed for any account sync? Re-check the "unable to process new
   applications" notice.
6. How do actions combine across `Continue` blocks?
7. Is the `/item-filter/about` condition list complete for each game, and which conditions are PoE1-only?
8. Encoding (UTF-8 with or without a BOM) for names like `Maelström Staff`, and current size or line limits.
9. Does PoE1 3.30's new "Item Tier" map to `UnidentifiedItemTier`?
10. ~~The exact valid PoE2 BaseType list per class.~~ Largely answered by FilterBlade's `BaseTypes.csv` (§5). Still open: is it complete for non-tiered bases, and how quickly is it synced after a patch?
11. What FilterBlade uses for PoE2 prices, and its thresholds.
12. Which raw poe.ninja variant fields (links, Foulborn, corrupted, gem level and quality) would PoE1 unique
    and gem tiering need? See `docs/api-endpoints.md` before touching `normalizeRow`.

---

### Method and traffic

- **Delegation:** two background research agents (PoE1 and PoE2), then a merge and the offline check in §6.
- **Requests made:** roughly 30 one-off GitHub, GGG docs and forum fetches. No poe.ninja calls.
- **Blocked sources:** poewiki and poe2wiki were not contacted (Cloudflare). One `curl` of
  /item-filter/about was blocked by Cloudflare and not retried; WebFetch read it instead.
- **The user's own filter files:** read only for keyword counts. Their contents are not copied here.
