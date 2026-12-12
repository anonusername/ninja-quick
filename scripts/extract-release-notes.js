// Extracts the CHANGELOG.md section for package.json's version into dist-notes/release-notes.md — the
// GitHub RELEASE BODY (applied after the builds with `gh release edit vX --notes-file`). Deliberately NOT
// in build/: electron-builder would bake it into latest*.yml, and electron-updater only computes the
// multi-version (fullChangelog) notes from the release feed when latest.yml has no releaseNotes.
// Hard-wrapped lines are joined into their bullet/paragraph (GitHub renders single newlines as <br>).
// Falls back to a generic line if the section is missing; --strict exits 1 instead (CI).
// Usage: node scripts/extract-release-notes.js [--strict] [--version=X.Y.Z] [changelogPath] [outPath]
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const args = process.argv.slice(2);
const strict = args.includes('--strict');
const versionArg = (args.find((a) => a.startsWith('--version=')) || '').slice(10); // test override
const positional = args.filter((a) => !a.startsWith('--'));
const changelogPath = positional[0] || path.join(root, 'CHANGELOG.md');
const outPath = positional[1] || path.join(root, 'dist-notes', 'release-notes.md');
const FALLBACK = 'Bug fixes and improvements.';

const version = versionArg || require(path.join(root, 'package.json')).version;
/** Joins continuation lines (anything non-blank that isn't a bullet/heading) onto the line above. */
function unwrap(sectionLines) {
  const out = [];
  for (const raw of sectionLines) {
    const line = raw.trimEnd();
    if (!line.trim()) { out.push(''); continue; }
    const isMarker = /^\s*([-*+]|\d+\.)\s/.test(line) || /^#/.test(line);
    if (!isMarker && out.length && out[out.length - 1] !== '') out[out.length - 1] += ' ' + line.trim();
    else out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

let notes = '';
try {
  const lines = fs.readFileSync(changelogPath, 'utf8').split(/\r?\n/);
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const heading = new RegExp(`^##\\s+v?${escaped}(\\s|$)`);
  const start = lines.findIndex((l) => heading.test(l));
  if (start !== -1) {
    let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
    if (end === -1) end = lines.length;
    notes = unwrap(lines.slice(start + 1, end)).trim();
  }
} catch (err) {
  console.warn(`Could not read ${changelogPath}: ${err.message}`);
}
if (!notes && strict) {
  console.error(`No CHANGELOG section for ${version} (--strict).`);
  process.exit(1);
}
if (!notes) {
  console.warn(`No CHANGELOG section for ${version} — using fallback text.`);
  notes = FALLBACK;
}
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, notes + '\n');
console.log(`Wrote ${outPath} (${notes.length} chars) for v${version}`);
