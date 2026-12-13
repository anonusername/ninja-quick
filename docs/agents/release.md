# Releasing, release notes, auto-update, icons

Detail split out of [AGENTS.md](../../AGENTS.md), which holds the rules and the index. Read this when your task touches this area.

## Releasing

`CHANGELOG.md`-driven versioning: bump `version` in `package.json`, add a `CHANGELOG.md` entry,
commit, then `git tag vX.Y.Z && git push origin vX.Y.Z`. That tag push triggers
`.github/workflows/release.yml`, which runs the integration test suite then builds all three OSes
via `electron-builder --publish always` and publishes a GitHub Release with installers +
`latest*.yml` auto-update manifests. `electron-builder`'s GitHub publish target defaults to
`releaseType: "draft"` — this repo sets `releaseType: "release"` in `package.json`'s
`build.publish` config so tags publish with no manual step. CI pins `actions/checkout`/
`actions/setup-node` to majors that declare the `node24` Actions runtime, and uses
`node-version: 22` (current LTS) because `electron-builder@26`'s `@electron/rebuild`/`node-abi`
dependencies require Node `>=22.12.0`.

`build-windows-release.ps1` (repo root) builds a local Windows installer + portable exe without
publishing — useful for a quick smoke-test build; pass `-SkipInstall` to build against whatever's
already in `node_modules` instead of running `npm ci` first.

## Release notes → "What's new"

`scripts/extract-release-notes.js` pulls `package.json`'s version section out of `CHANGELOG.md` (wrapped
lines joined) into `dist-notes/release-notes.md`; CI runs it `--strict` in the test job (no section → no
release) and a final `release-notes` job writes it into the GitHub **release body** with `gh release
edit`. It is deliberately **not** `build/release-notes.md`: electron-builder would bake that into
`latest*.yml`, and electron-updater's GitHubProvider only reads the release feed — where
`autoUpdater.fullChangelog = true` yields every version between the user's and the new one — when the
yml has no `releaseNotes`. `main.js` `normalizeReleaseNotes` flattens the remote HTML/array into
structured plain lines (`# vX`, `## heading`, `- bullet`, `**bold**`); the renderer builds the modal with
`createElement`/`textContent` only. The payload is persisted to `{userData}/pending-whats-new.json` and
`get-whats-new` returns it once on the first launch of that version. macOS (unsigned) gets
`update-available` with notes + a Download link (the repo URL is whitelisted in `open-external`).
**So: write the CHANGELOG section as `## X.Y.Z — date` before tagging.** Releases before 1.1.9 have
empty bodies and contribute no notes.

## Auto-update

`electron-updater` (main.js `initAutoUpdater`) checks GitHub Releases once at startup and then
every 4 hours (`UPDATE_CHECK_INTERVAL_MS`) for as long as the app stays open, stopping the repeat
checks once an update has actually been downloaded (the user already has a restart prompt at that
point). Gated by `app.isPackaged`, so `npx electron . --dev` never hits the network for this. Works
out of the box on Windows/Linux; macOS auto-update is inert until the app is code-signed and
notarized (see README's "Signing & macOS auto-update" section) — that's a documented limitation,
not a bug.

## App icon & system tray

`assets/ninja-quick-icon.png` (1024×1024, transparent background) is the single master icon —
`build/icon.png` is a copy of it, and `package.json`'s `win`/`mac`/`linux` build config all point
straight at that one PNG; `electron-builder` auto-converts it to `.ico`/`.icns` per-platform at
build time (no `.ico`/`.icns` binaries are committed). `assets/tray-icon.png` (32×32) is a resized
derivative of the same master. `main.js`'s `BrowserWindow` sets `icon:` explicitly so dev mode
(`npx electron . --dev`) shows the real icon too, not Electron's default.

**`scripts/generate-tray-icon.js` is obsolete** — it hand-builds a plain amber placeholder square
and would silently overwrite the real tray icon if run. Don't run it; regenerate icons only by
reprocessing `assets/ninja-quick-icon.png` (flood-fill transparency from the corners + resize, see
the git history around the icon-replacement commit for the exact script) and re-deriving
`build/icon.png`/`assets/tray-icon.png` from the result.
