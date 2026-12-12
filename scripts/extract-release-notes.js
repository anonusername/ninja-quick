// Extracts the CHANGELOG.md section for package.json's version into build/release-notes.md, which
// electron-builder picks up as the GitHub release body / latest*.yml releaseNotes (and electron-updater
// hands to the app as info.releaseNotes). Falls back to a generic line if the section is missing.
// Usage: node scripts/extract-release-notes.js [changelogPath] [outPath]
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const changelogPath = process.argv[2] || path.join(root, 'CHANGELOG.md');
const outPath = process.argv[3] || path.join(root, 'build', 'release-notes.md');
const FALLBACK = 'Bug fixes and improvements.';

const version = require(path.join(root, 'package.json')).version;
let notes = '';
try {
  const lines = fs.readFileSync(changelogPath, 'utf8').split(/\r?\n/);
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const heading = new RegExp(`^##\\s+v?${escaped}(\\s|$)`);
  const start = lines.findIndex((l) => heading.test(l));
  if (start !== -1) {
    let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
    if (end === -1) end = lines.length;
    notes = lines.slice(start + 1, end).join('\n').trim();
  }
} catch (err) {
  console.warn(`Could not read ${changelogPath}: ${err.message}`);
}
if (!notes) {
  console.warn(`No CHANGELOG section for ${version} — using fallback text.`);
  notes = FALLBACK;
}
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, notes + '\n');
console.log(`Wrote ${outPath} (${notes.length} chars) for v${version}`);
