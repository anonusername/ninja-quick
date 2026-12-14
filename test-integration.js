/**
 * Integration test — validates the poe.ninja API-client data pipeline:
 * 1. League detection for both games (POE2 first, per priority)
 * 2. Category fetch returns a normalized, populated shape
 * 3. Cache read/write round-trip
 * 4. Search across categories
 * 5. Top 10 most expensive items in every single league (Standard included), both games
 *
 * poe.ninja's API is an undocumented third party surface (see docs/api-endpoints.md) — these
 * checks are deliberately structural (counts, non-emptiness, uniqueness) and never assert
 * specific item names or leagues, since both change constantly.
 */

const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const api = require('./lib/ninja-api');
const { getCategories } = require('./lib/categories');

const POLITE_DELAY_MS = 300; // spread requests out a little even in tests — same server as the app
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Convert an item's (amount, unit) into the league's primary-currency-equivalent number, using
 * the exchange rate table from getExchangeRates(). `rates[unit]` means "this many `unit` equal
 * 1 primary", so amount-in-primary = amount / rates[unit] for any non-primary unit. Returns null
 * if the unit is unrecognized (no rate available) — callers should exclude those from ranking
 * rather than silently misrank them.
 */
function toPrimaryEquivalent({ amount, unit }, { primary, rates }) {
  if (unit.toLowerCase() === primary.toLowerCase()) return amount;
  const rateKey = Object.keys(rates).find((k) => k.toLowerCase() === unit.toLowerCase());
  if (!rateKey || !rates[rateKey]) return null;
  return amount / rates[rateKey];
}

/**
 * Fetch every category for a game+league, rank all items by primary-currency-equivalent value,
 * and return the top 10. Returns { rates, top10, totalItems }. `top10` is [] for leagues with no
 * economy data at all (e.g. non-indexed Standard/Hardcore leagues poe.ninja doesn't track) — that
 * is a valid, expected outcome, not a failure.
 */
async function topExpensiveItemsForLeague(game, league) {
  const rates = (await api.getExchangeRates(game, league.displayName)) || { primary: 'Chaos', rates: {} }; // null = unknown
  await sleep(POLITE_DELAY_MS);

  const ranked = [];
  for (const cat of getCategories(game)) {
    const items = await api.fetchCategory(game, league.displayName, cat);
    for (const item of items) {
      if (item.amount === null) continue;
      const primaryEquivalent = toPrimaryEquivalent(item, rates);
      if (primaryEquivalent === null) continue;
      ranked.push({ name: item.name, category: cat, value: item.value, unit: item.unit, primaryEquivalent });
    }
    await sleep(POLITE_DELAY_MS);
  }

  ranked.sort((a, b) => b.primaryEquivalent - a.primaryEquivalent);
  return { rates, top10: ranked.slice(0, 10), totalItems: ranked.length };
}

// Fixture-only mirrors of the renderer's Mechanic Rewards resolution logic (renderer.js's
// resolveConsumables / mechanicTopDrop). Reimplemented here rather than imported — the renderer is
// browser-sandboxed (no require), the same reason Test 10 reimplements ranking via
// toPrimaryEquivalent instead of importing convertAmount. Kept tiny so drift is obvious.
function flattenConsumablesFixture(mech, gameData) {
  const out = [];
  const seenAuto = new Set();
  for (const spec of mech.consumables || []) {
    if (spec.match) {
      // Self-filling `{match: {names, categories}}` spec (mirrors renderer.js resolveConsumables):
      // a category whose slug matches is included whole, otherwise rows whose name matches.
      const re = (list) => (list || []).map((src) => new RegExp(src, 'i'));
      const names = re(spec.match.names);
      const cats = re(spec.match.categories);
      for (const [category, entry] of Object.entries(gameData)) {
        if (category.startsWith('__') || !entry || !Array.isArray(entry.items)) continue;
        const whole = cats.some((r) => r.test(category));
        for (const item of entry.items) {
          if (!whole && !names.some((r) => r.test(item.name))) continue;
          const key = `${category}::${item.name}`;
          if (seenAuto.has(key)) continue;
          seenAuto.add(key);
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
      out.push({ item, category: spec.category });
    }
  }
  return out;
}

function topDropFixture(mech, gameData, toPrimary) {
  const pool = flattenConsumablesFixture(mech, gameData);
  for (const src of mech.sources || []) {
    for (const name of src.uniques || []) {
      for (const [cat, entry] of Object.entries(gameData)) {
        if (!cat.startsWith('unique-') || !entry || !Array.isArray(entry.items)) continue;
        for (const item of entry.items) if (item.name === name) pool.push({ item, category: cat });
      }
    }
  }
  let best = null;
  for (const { item } of pool) {
    const v = toPrimary(item);
    if (v === null) continue;
    if (!best || v > best.value) best = { item, value: v };
  }
  return best;
}

// ── Test framework ─────────────────────────

let passCount = 0;
let failCount = 0;
const failures = [];

function assert(condition, msg) {
  if (condition) {
    passCount++;
  } else {
    failCount++;
    failures.push(msg);
    console.error(`FAIL: ${msg}`);
  }
}

// ── Test Suite ─────────────────────────────

async function runTests() {
  // ═══ Test 1: POE2 League Detection (priority game, checked first) ══════
  console.log('\n═══ Test 1: POE2 League Detection ═══');
  const poe2Leagues = await api.getLeagues('poe2');
  assert(poe2Leagues.length > 0, `POE2: leagues detected (${poe2Leagues.length})`);
  assert(
    poe2Leagues.every((l) => typeof l.slug === 'string' && l.slug.length > 0 && typeof l.displayName === 'string'),
    'POE2: every league has a non-empty slug and displayName'
  );
  console.log(`  Found ${poe2Leagues.length} POE2 leagues: ${poe2Leagues.map((l) => l.displayName).join(', ')}`);

  // ═══ Test 2: POE1 League Detection ══════
  console.log('\n═══ Test 2: POE1 League Detection ═══');
  const poe1Leagues = await api.getLeagues('poe1');
  assert(poe1Leagues.length > 0, `POE1: leagues detected (${poe1Leagues.length})`);
  console.log(`  Found ${poe1Leagues.length} POE1 leagues: ${poe1Leagues.map((l) => l.displayName).join(', ')}`);

  // ═══ Test 3: POE2 Currency Fetch ══════
  // POE2's newest temp league (poe2Leagues[0]) can be just-launched with no prices yet, so the
  // structural POE2 checks run against "Early Access" (always priced) when poe.ninja lists it,
  // falling back to the first league otherwise.
  const poe2League = (poe2Leagues.find((l) => l.displayName === 'Early Access') || poe2Leagues[0]).displayName;
  console.log(`\n═══ Test 3: POE2 Currency (${poe2League}) ═══`);
  const poe2Currency = await api.fetchCategory('poe2', poe2League, 'currency');
  assert(poe2Currency.length > 20, `POE2 currency: ${poe2Currency.length} items (>20)`);

  const poe2WithValues = poe2Currency.filter((i) => i.value.length > 0);
  assert(
    poe2WithValues.length > poe2Currency.length * 0.5,
    `POE2 currency: ${poe2WithValues.length}/${poe2Currency.length} items have values (>50%)`
  );

  const uniquePoe2Names = new Set(poe2Currency.map((i) => i.name.toLowerCase()));
  assert(uniquePoe2Names.size === poe2Currency.length, `POE2 currency: ${uniquePoe2Names.size} unique names out of ${poe2Currency.length}`);

  const poe2WithAmount = poe2Currency.filter((i) => typeof i.amount === 'number' && typeof i.unit === 'string' && i.unit.length > 0);
  assert(poe2WithAmount.length === poe2WithValues.length, `POE2 currency: amount/unit populated wherever value is (${poe2WithAmount.length}/${poe2WithValues.length})`);

  const poe2WithTrend = poe2Currency.filter((i) => Array.isArray(i.trend));
  assert(poe2WithTrend.length > 0, `POE2 currency: at least some rows have trend data (${poe2WithTrend.length}/${poe2Currency.length})`);

  console.log('  Sample items:');
  for (const item of poe2Currency.slice(0, 3)) {
    console.log(`    - ${item.name}: ${item.value || '(no value)'} ${item.changePercent} [amount=${item.amount} unit=${item.unit} trend=${item.trend ? item.trend.length + 'pts' : 'none'}]`);
  }

  // ═══ Test 4: POE1 Currency Fetch ══════
  // Tests 4/5/8/9 exercise POE1's endpoint quirks (singular UniqueWeapon type, legacy value schema)
  // and value richness against REAL data. A just-launched temp league (poe1Leagues[0]) often has no
  // economy yet — poe.ninja publishes prices only once trading starts — so the richness assertions
  // would fail for reasons unrelated to the client. Probe the temp league first, then fall back to
  // the first POE1 league with a populated currency market (a permanent league like Standard always
  // has one). The quirks are POE1-wide, not temp-league-specific, so any populated league exercises
  // them identically. See renderer's new-league empty-economy handling for the app-side counterpart.
  let poe1League = poe1Leagues[0].displayName;
  let poe1Currency = await api.fetchCategory('poe1', poe1League, 'currency');
  if (poe1Currency.length <= 20) {
    const sparse = poe1League;
    for (const l of poe1Leagues) {
      const c = await api.fetchCategory('poe1', l.displayName, 'currency');
      if (c.length > 20) { poe1League = l.displayName; poe1Currency = c; break; }
    }
    console.log(
      poe1League === sparse
        ? `  ⚠ No POE1 league has a populated currency market yet (temp league "${sparse}" is empty/sparse) — expected at league launch.`
        : `  ℹ Temp league "${sparse}" has no economy yet; running POE1 endpoint checks against "${poe1League}" instead.`
    );
  }
  console.log(`\n═══ Test 4: POE1 Currency (${poe1League}) ═══`);
  assert(poe1Currency.length > 20, `POE1 currency: ${poe1Currency.length} items (>20)`);

  const poe1WithValues = poe1Currency.filter((i) => i.value.length > 0);
  assert(
    poe1WithValues.length > poe1Currency.length * 0.5,
    `POE1 currency: ${poe1WithValues.length}/${poe1Currency.length} items have values (>50%)`
  );

  const poe1WithAmount = poe1Currency.filter((i) => typeof i.amount === 'number' && typeof i.unit === 'string' && i.unit.length > 0);
  assert(poe1WithAmount.length === poe1WithValues.length, `POE1 currency: amount/unit populated wherever value is (${poe1WithAmount.length}/${poe1WithValues.length})`);

  console.log('  Sample items:');
  for (const item of poe1Currency.slice(0, 3)) {
    console.log(`    - ${item.name}: ${item.value || '(no value)'} ${item.changePercent} [amount=${item.amount} unit=${item.unit} trend=${item.trend ? item.trend.length + 'pts' : 'none'}]`);
  }

  // ═══ Test 5: POE1 Unique Weapons (singular-type-name endpoint quirk) ══════
  console.log(`\n═══ Test 5: POE1 Unique Weapons (${poe1League}) ═══`);
  const poe1Weapons = await api.fetchCategory('poe1', poe1League, 'unique-weapons');
  assert(poe1Weapons.length > 100, `POE1 unique weapons: ${poe1Weapons.length} items (>100)`);

  // Names should be plentiful and diverse (catches a degenerate constant-name response), but NOT a
  // fixed fraction of rows: poe.ninja lists the same unique at multiple prices (links/corrupted/
  // relic variants), and a long-lived league like Standard accumulates enough of these that distinct
  // names run well under half the rows (e.g. 370 distinct / 766 rows). Assert a healthy absolute
  // floor of distinct names + no over-count instead of a row-ratio.
  const uniquePoe1WeaponNames = new Set(poe1Weapons.map((i) => i.name.toLowerCase()));
  assert(
    uniquePoe1WeaponNames.size <= poe1Weapons.length && uniquePoe1WeaponNames.size > 100,
    `POE1 weapons: ${uniquePoe1WeaponNames.size} distinct names out of ${poe1Weapons.length} rows`
  );

  const poe1WeaponsWithValues = poe1Weapons.filter((i) => i.value.length > 0);
  assert(
    poe1WeaponsWithValues.length > 0,
    `POE1 unique weapons: at least some rows have a value (${poe1WeaponsWithValues.length}/${poe1Weapons.length})`
  );

  // POE1's stash/item family uses the legacy chaosValue/exaltedValue/divineValue schema (no
  // core.primary) — confirm amount/unit still comes through via extractValue's fallback chain.
  const poe1WeaponsWithAmount = poe1Weapons.filter((i) => typeof i.amount === 'number' && typeof i.unit === 'string' && i.unit.length > 0);
  assert(
    poe1WeaponsWithAmount.length === poe1WeaponsWithValues.length,
    `POE1 unique weapons: amount/unit populated wherever value is (${poe1WeaponsWithAmount.length}/${poe1WeaponsWithValues.length})`
  );

  // ═══ Test 6: POE2 Unique Weapons (plural-type-name endpoint quirk) ══════
  // Stash-family (unique) data is only published for leagues poe.ninja actively indexes. Around a
  // POE2 league launch NO league may have it (observed 2026-12-11: Early Access had currency but 0
  // uniques; the new league had nothing yet), so try each league and skip with a warning — not a
  // failure — when none has any, mirroring Test 4's POE1 launch-window fallback.
  let poe2WeaponsLeague = poe2League;
  let poe2Weapons = await api.fetchCategory('poe2', poe2League, 'unique-weapons');
  if (poe2Weapons.length <= 30) {
    for (const l of poe2Leagues) {
      if (l.displayName === poe2League) continue;
      const w = await api.fetchCategory('poe2', l.displayName, 'unique-weapons');
      if (w.length > 30) { poe2WeaponsLeague = l.displayName; poe2Weapons = w; break; }
    }
  }
  console.log(`\n═══ Test 6: POE2 Unique Weapons (${poe2WeaponsLeague}) ═══`);
  if (poe2Weapons.length <= 30) {
    console.log('  ⚠ No POE2 league has unique-item data right now (league-launch window) — skipping this check.');
  } else {
    assert(poe2Weapons.length > 30, `POE2 unique weapons: ${poe2Weapons.length} items (>30)`);
  }

  // ═══ Test 7: Unknown category degrades gracefully ══════
  console.log('\n═══ Test 7: Unknown Category ═══');
  const bogus = await api.fetchCategory('poe2', poe2League, 'not-a-real-category-xyzzy');
  assert(Array.isArray(bogus) && bogus.length === 0, `Unknown category returns [] (got ${JSON.stringify(bogus)})`);

  // ═══ Test 8: Cache Read/Write Round-Trip ══════
  console.log('\n═══ Test 8: Cache Round-Trip ═══');
  const cacheDir = path.join(app.getPath('userData'), '.cache', 'test-cache');
  if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });

  const testData = { currency: poe1Currency.slice(0, 5), weapons: poe1Weapons.slice(0, 3) };
  const cacheFile = path.join(cacheDir, 'test_economy.json');
  fs.writeFileSync(cacheFile, JSON.stringify(testData, null, 2));

  const readBack = JSON.parse(fs.readFileSync(cacheFile, 'utf-8'));
  assert(readBack.currency.length === 5, `Cache: currency count matches (got ${readBack.currency.length})`);
  // Guard the row access: if no POE1 league had data at all (extreme launch-week case), poe1Weapons
  // is [] — assert a clean failure rather than throwing an uncaught TypeError that aborts the suite.
  assert(poe1Weapons.length > 0 && readBack.weapons[0].name === poe1Weapons[0].name, 'Cache: first weapon name matches');

  fs.unlinkSync(cacheFile);
  fs.rmSync(cacheDir, { recursive: true });

  // ═══ Test 9: Search Simulation ══════
  console.log('\n═══ Test 9: Search Simulation ═══');
  const allItems = [...poe1Currency, ...poe1Weapons];

  const orbResults = allItems.filter((i) => i.name.toLowerCase().includes('orb'));
  assert(orbResults.length > 0, `Search "orb": ${orbResults.length} results (>0)`);

  const xyzzyResults = allItems.filter((i) => i.name.toLowerCase().includes('xyzzy'));
  assert(xyzzyResults.length === 0, `Search "xyzzy": ${xyzzyResults.length} results (===0)`);

  const firstItem = allItems[0];
  if (firstItem) {
    const lowerName = firstItem.name.toLowerCase();
    const matchByLowercase = allItems.filter((i) => i.name.toLowerCase() === lowerName);
    assert(matchByLowercase.length > 0, `Search is case-insensitive: found ${matchByLowercase.length} matches for "${lowerName}"`);
  }

  // ═══ Test 10: Top 10 Most Expensive Items — every league, both games (POE2 first) ══════
  // Standard/hardcore leagues are often not "indexed" by poe.ninja (no active economy tracking),
  // so an empty top10 there is a valid outcome, not a failure — only assert on leagues with data.
  for (const [game, leagues] of [
    ['poe2', poe2Leagues],
    ['poe1', poe1Leagues],
  ]) {
    for (const league of leagues) {
      console.log(`\n═══ Test 10: Top 10 Most Expensive — ${game.toUpperCase()} / ${league.displayName} ═══`);
      const { rates, top10, totalItems } = await topExpensiveItemsForLeague(game, league);

      if (totalItems === 0) {
        console.log(`  (no economy data for this league — likely not actively indexed)`);
        continue;
      }

      assert(top10.length > 0 && top10.length <= 10, `${game}/${league.displayName}: top10 has ${top10.length} entries (1-10)`);
      const sorted = top10.every((item, i) => i === 0 || item.primaryEquivalent <= top10[i - 1].primaryEquivalent);
      assert(sorted, `${game}/${league.displayName}: top10 is sorted descending by value`);
      assert(
        top10.every((item) => typeof item.name === 'string' && item.name.length > 0),
        `${game}/${league.displayName}: every top10 entry has a name`
      );

      top10.forEach((item, i) => {
        // Only show the "≈ X <primary>" conversion when it's an actual cross-currency
        // conversion — an item already priced in the league's primary unit doesn't need
        // "6895 Divine ≈ 6895.0000 Divine" repeating the same number back at itself.
        const converted =
          item.unit.toLowerCase() === rates.primary.toLowerCase()
            ? ''
            : ` ≈ ${item.primaryEquivalent.toFixed(4)} ${rates.primary}`;
        console.log(`  ${i + 1}. ${item.name} (${item.category}) — ${item.value}${converted}`);
      });
    }
  }

}

/** Test 11 — fully OFFLINE (reads only committed data + fixtures; no poe.ninja traffic). Split out of
 * runTests so it can run alone: `NINJA_OFFLINE_ONLY=1` (or `--offline-only`) skips the network tests. */
async function runOfflineMechanicTests() {
  // ═══ Test 11: Mechanic Rewards data + ranking (structural, offline) ══════
  // The Mechanic Rewards view ranks a curated mechanic->drops map against cached economy data.
  // These checks are OFFLINE and structural per repo policy — they validate the committed
  // data/mechanic-drops.json (which is hand-curated per league) and the ranking/flatten LOGIC over
  // a fixture cache, without asserting any specific live item name (which can be absent early-league).
  console.log('\n═══ Test 11: Mechanic Rewards data + ranking ═══');
  const { getMechanicMap } = require('./lib/mechanic-drops');
  const KINDS = new Set(['pinnacle-boss', 'mechanic-boss', 'encounter']);
  // `ids` subsets only work on EXCHANGE-family categories (rows keyed by a stable slug id). Stash-family
  // categories (unique-*, invitations, temples, …) have unstable per-league NUMERIC ids, so an `ids`
  // filter there silently matches nothing. Expand this allowlist only after confirming a category is
  // exchange-family (see docs/api-endpoints.md). Currently `fragments` and `threads` use ids (POE1).
  const IDS_ALLOWED = new Set(['fragments', 'threads']);

  // Validate BOTH games' committed maps: shape, consumable slugs valid for that game, no `ids` on
  // unique-* (unstable numeric ids), and no wiki "(variant)" suffixes in unique names (those never
  // match poe.ninja's plain row names — they'd be permanent "—" rows).
  for (const game of ['poe1', 'poe2']) {
    const map = getMechanicMap(game);
    const cats = getCategories(game);
    assert(Object.keys(map).length > 0, `${game}: mechanic map has ${Object.keys(map).length} mechanics (>0)`);
    let ok = true;
    for (const [key, mech] of Object.entries(map)) {
      if (typeof mech.label !== 'string' || !Array.isArray(mech.consumables) || !Array.isArray(mech.sources)) ok = false;
      if (mech.expected !== undefined && !(Array.isArray(mech.expected) && mech.expected.every((e) => typeof e === 'string'))) { ok = false; console.error(`  [${game}] bad expected list: ${key}`); }
      for (const spec of mech.consumables || []) {
        if (spec.match) {
          // Self-filling spec: needs at least one compilable pattern and no fixed category/ids.
          const lists = [spec.match.names, spec.match.categories];
          const compiles = lists.every((l) => l === undefined || (Array.isArray(l) && l.every((src) => { try { new RegExp(src, 'i'); return typeof src === 'string'; } catch { return false; } })));
          const nonEmpty = lists.some((l) => Array.isArray(l) && l.length > 0);
          if (!compiles || !nonEmpty || spec.category || spec.ids) { ok = false; console.error(`  [${game}] bad match spec: ${key}`); }
          continue;
        }
        if (!cats.includes(spec.category)) { ok = false; console.error(`  [${game}] bad consumable category: ${key} -> ${spec.category}`); }
        if (spec.ids && !IDS_ALLOWED.has(spec.category)) { ok = false; console.error(`  [${game}] ids on a non-exchange-family category (would silently no-op): ${key} -> ${spec.category}`); }
      }
      for (const src of mech.sources || []) {
        if (typeof src.name !== 'string' || !KINDS.has(src.kind) || !Array.isArray(src.uniques)) { ok = false; console.error(`  [${game}] bad source in ${key}`); }
        for (const u of src.uniques || []) {
          if (/\(/.test(u)) { ok = false; console.error(`  [${game}] unique name has a "(variant)" suffix (won't match poe.ninja): ${key} -> ${u}`); }
        }
      }
    }
    assert(ok, `${game}: every mechanic well-formed; consumable slugs valid; no ids on unique-*; no "(variant)" unique names`);
  }

  // Fixture cache — exercises id-subset filtering, the no-id stale-cache fallback, and ranking.
  const fixtureRates = { primary: 'Divine', rates: { chaos: 100, exalted: 10 } };
  const fixture = {
    __meta: { rates: fixtureRates },
    omens: { items: [ { id: 'keep', name: 'Kept Omen', amount: 5, unit: 'Divine' }, { id: 'drop', name: 'Dropped Omen', amount: 2, unit: 'Divine' } ] },
    'unique-weapons': { items: [ { id: 42, name: 'Fixture Blade', amount: 20, unit: 'Divine' } ] },
    legacy: { items: [ { name: 'No-Id Row', amount: 1, unit: 'Divine' } ] }, // predates the `id` field
  };
  const toPrimary = (item) => toPrimaryEquivalent(item, fixtureRates);

  // Flatten with an id-subset: only the matching id survives (both rows carry ids here).
  const subset = { consumables: [{ category: 'omens', ids: ['keep'] }] };
  const subsetRows = flattenConsumablesFixture(subset, fixture);
  assert(subsetRows.length === 1 && subsetRows[0].item.id === 'keep', `Consumable id-subset keeps only listed ids (${subsetRows.length} row)`);

  // Whole-category (no ids): every row.
  const whole = { consumables: [{ category: 'omens' }] };
  assert(flattenConsumablesFixture(whole, fixture).length === 2, 'Whole-category consumable includes every row');

  // Stale-cache fallback: an id-subset over a category whose rows predate `id` degrades to whole-category.
  const staleSubset = { consumables: [{ category: 'legacy', ids: ['whatever'] }] };
  assert(flattenConsumablesFixture(staleSubset, fixture).length === 1, 'Id-subset degrades to whole-category when rows lack id');

  // Ranking: top single-drop value picks the most valuable drop (the unique here, 20 Divine).
  const rankMech = { consumables: [{ category: 'omens' }], sources: [{ name: 'Fixture Blade', kind: 'pinnacle-boss', uniques: ['Fixture Blade'] }] };
  const top = topDropFixture(rankMech, fixture, toPrimary);
  assert(top && top.value === 20, `Top single-drop value picks the most valuable drop (got ${top && top.value})`);

  // Self-filling `match` spec: a fake `forgemarks` category matches whole, a stray currency row matches by
  // name, and look-alike names ("The Triskelion Reforged", "Vorana's Siege") must NOT match.
  const conq = getMechanicMap('poe2').conquerors;
  assert(conq && Array.isArray(conq.expected) && conq.expected.length > 0, 'poe2 `conquerors` mechanic exists with an expected list');
  const matchFixture = {
    forgemarks: { items: [ { name: 'Anything Here', amount: 3, unit: 'Divine' }, { name: 'Other', amount: 1, unit: 'Divine' } ] },
    currency: { items: [ { name: 'Bloodvial of Komaki', amount: 2, unit: 'Divine' }, { name: 'Chaos Orb', amount: 1, unit: 'Divine' } ] },
    'unique-armour': { items: [ { name: 'The Triskelion Reforged', amount: 9, unit: 'Divine' } ] },
    fragments: { items: [ { name: "Vorana's Siege", amount: 1, unit: 'Divine' }, { name: 'Wraeclast Besieged', amount: 1, unit: 'Divine' }, { name: 'Siegebreaker', amount: 1, unit: 'Divine' } ] },
  };
  const matched = flattenConsumablesFixture(conq, matchFixture);
  assert(matched.length === 3, `Conquerors match spec: fake forgemarks category (2) + Bloodvial row (1) match, nothing else (${matched.length})`);
  assert(!matched.some((m) => /Reforged|Siege|Besieged/.test(m.item.name)), 'Conquerors match spec: no false positives on Reforged/Siege look-alikes');
  assert(flattenConsumablesFixture(conq, { currency: { items: [ { name: 'Chaos Orb' } ] } }).length === 0, 'match spec: an unrelated cache resolves to nothing');

  // Item variants (offline, synthetic rows shaped like poe.ninja's): label from raw `variant`, gem
  // level/quality, links, map tier; null when nothing distinguishes the row; Runeforged not labelled in PoE2.
  console.log('\n═══ Test 12: variant labels (offline) ═══');
  const { variantLabel } = require('./lib/ninja-api');
  assert(variantLabel({ name: 'Abyss Tablet', variant: 'Rare' }, 'poe2') === 'Rare', 'variant: tablet rarity passes through');
  assert(variantLabel({ variant: '21/23c', gemLevel: 21, gemQuality: 23, corrupted: true }, 'poe1') === '21/23c', 'variant: gem raw variant kept');
  assert(variantLabel({ gemLevel: 20, gemQuality: 20, corrupted: true }, 'poe1') === '20/20c', 'variant: gem label built from level/quality when variant missing');
  assert(variantLabel({ variant: 'Gem Level', links: 6 }, 'poe1') === 'Gem Level, 6L', 'variant: links appended');
  assert(variantLabel({ links: 4 }, 'poe1') === null, 'variant: <5 links adds nothing');
  assert(variantLabel({ mapTier: 16 }, 'poe1') === 'T16' && variantLabel({ variant: 'T16', mapTier: 16 }, 'poe1') === 'T16', 'variant: map tier, not duplicated');
  assert(variantLabel({ corrupted: true }, 'poe1') === 'Corrupted', 'variant: corrupted non-gem');
  assert(variantLabel({ variant: 'Runeforged' }, 'poe2') === null, 'variant: poe2 Runeforged left to baseType');
  assert(variantLabel({ name: 'Chaos Orb' }, 'poe2') === null && variantLabel(null, 'poe2') === null, 'variant: plain/absent row -> null');

}

async function finish() {
  // ═══ Summary ══════
  console.log('\n' + '='.repeat(50));
  console.log(`RESULTS: ${passCount} passed, ${failCount} failed`);
  if (failures.length > 0) {
    console.log('Failures:');
    failures.forEach((f) => console.log(`  - ${f}`));
  }

  app.exit(failCount > 0 ? 1 : 0);
}

const OFFLINE_ONLY = process.env.NINJA_OFFLINE_ONLY === '1' || process.argv.includes('--offline-only');

app.whenReady().then(async () => {
  if (!OFFLINE_ONLY) await runTests();
  else console.log('NINJA_OFFLINE_ONLY: skipping the network tests (1-10); running the offline mechanic block only');
  await runOfflineMechanicTests();
  await finish();
}).catch((err) => {
  console.error('Test crashed:', err);
  app.exit(1);
});
