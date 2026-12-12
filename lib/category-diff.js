/**
 * Pure "which categories did poe.ninja add?" bookkeeping for the live-category cache entry
 * (`__categories`). No Electron/fs here so it can be unit-tested offline (see main.js's
 * writeCategoriesToCache, the only caller).
 *
 * `seen` is a cumulative set of every slug ever discovered for the game+league and NEVER shrinks, so a
 * short/partial scrape can't make an old category look "new" on the next full scrape. The first
 * discovery (no `seen` yet) seeds it silently — nothing is reported as added. Afterwards, slugs not in
 * `seen` are appended to `added` ({slug, label, firstSeen}) and then to `seen`; `added` entries older
 * than ADDED_RETENTION_MS are dropped.
 */

const ADDED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** @param prev the previous `__categories` entry (or undefined)
 *  @param categories [{slug, label}] from the scrape
 *  @returns the new `__categories` entry */
function mergeCategoryDiscovery(prev, categories, now = Date.now()) {
  const list = Array.isArray(categories) ? categories : [];
  const hadSeen = !!(prev && Array.isArray(prev.seen));
  const seen = new Set(hadSeen ? prev.seen : []);
  let added = prev && Array.isArray(prev.added) ? prev.added.filter((a) => a && now - a.firstSeen < ADDED_RETENTION_MS) : [];
  for (const c of list) {
    if (!c || !c.slug) continue;
    if (hadSeen && !seen.has(c.slug)) added.push({ slug: c.slug, label: c.label || null, firstSeen: now });
    seen.add(c.slug);
  }
  return { categories: list, discoveredAt: now, seen: [...seen], added };
}

module.exports = { mergeCategoryDiscovery, ADDED_RETENTION_MS };
