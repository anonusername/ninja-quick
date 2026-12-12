/**
 * Mechanic-drops map loader (main-process only, no DOM).
 *
 * Reads the committed, hand-verified data/mechanic-drops.json at require-time and hands it to the
 * renderer (via main.js's `get-mechanic-map` IPC) for the Mechanic Rewards view. There is NO runtime
 * dependency on poe.ninja or the wiki here — this is a static shipped dataset, exactly like
 * data/item-descriptions.json (see lib/ninja-api.js). The file is keyed by game (both `poe1` and
 * `poe2`). Re-seed it with scripts/discover-mechanic-drops.js at each new league; a missing/absent
 * file (or game key) is a graceful "no mechanics" (empty map), not an error.
 *
 * Shape (per game): { [mechanicKey]: { label, consumables: [{category, ids?} | {match}], sources: [{name, kind, uniques[]}], expected? } }
 * - `kind` ∈ 'pinnacle-boss' | 'mechanic-boss' | 'encounter'
 * - `consumables[].category` is a poe.ninja category slug (see lib/categories.js). No `ids` => the whole
 *   category belongs to the mechanic; `ids` restricts to specific rows and is only valid for
 *   exchange-family categories (stable slug ids) — never unique-* (unstable numeric ids).
 * - A consumable may instead be `{ match: { names: [regex], categories: [regex] } }` (case-insensitive): a
 *   best-effort, self-filling spec resolved by the renderer against whatever is cached (no fixed slug, so
 *   it never needs lib/categories.js to list it). `expected: [string]` on a mechanic is shown as "Waiting
 *   for poe.ninja to list" while nothing matches.
 */

const path = require('path');

let mechanicDrops = {};
try {
  mechanicDrops = require(path.join(__dirname, '..', 'data', 'mechanic-drops.json'));
} catch {
  // absent in a checkout before the first seed — treated as "no mechanics" everywhere below
}

/** The mechanic map for one game ({} if the file/game key is absent). The top-level `_note`
 * documentation key sits beside the per-game keys, so indexing by game never returns it. */
function getMechanicMap(game) {
  const forGame = mechanicDrops[game];
  if (!forGame || typeof forGame !== 'object') return {};
  return forGame;
}

module.exports = { getMechanicMap };
