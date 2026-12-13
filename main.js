const { app, BrowserWindow, ipcMain, shell, Tray, Menu, globalShortcut, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const ninjaApi = require('./lib/ninja-api');
const { getCategories } = require('./lib/categories');
const { getMechanicMap } = require('./lib/mechanic-drops');
const { discoverCategories } = require('./lib/category-discovery');
const { mergeCategoryDiscovery } = require('./lib/category-diff');
const { autoUpdater } = require('electron-updater');

// Windows taskbar grouping/notifications need a stable AppUserModelId — without it, price-alert
// notifications can show up under a generic "Electron" identity instead of ninja-quick.
if (process.platform === 'win32') {
  app.setAppUserModelId('com.ninjaquick.app');
}

// A background tray app launching a second instance would just fight the first one over the
// cache files and the global hotkey — focus the existing window instead.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

// Live category list is re-scraped at most this often per game+league — categories change on a
// league-cycle timescale (new PoE leagues add/remove economy categories every few months), not
// continuously, so there's no need to hit the live site on every launch.
const CATEGORY_DISCOVERY_TTL_MS = 24 * 60 * 60 * 1000;

let mainWindow;
let tray = null;
let isQuitting = false;
const HOTKEY = 'CommandOrControl+Shift+Space';
let hotkeyRegistered = false;

// Spread a full category refresh over roughly an hour so we don't hammer poe.ninja —
// the API calls themselves are fast; this pacing is deliberate politeness, not a technical need.
const FULL_REFRESH_SPREAD_MS = 60 * 60 * 1000;
const MIN_STAGGER_MS = 5_000;

// ── Cache directory ────────────────────────
//
// Cache is scoped per game+league (not just per game) — leagues are economically independent,
// and a cache keyed only by game meant switching leagues could show stale prices from whichever
// league was cached before, with nothing to tell the two apart. One file per game+league.

const CACHE_DIR = path.join(app.getPath('userData'), '.cache');

function ensureCacheDir() {
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
}

const VALID_GAMES = new Set(['poe1', 'poe2']);
const isValidGame = (g) => typeof g === 'string' && VALID_GAMES.has(g);

function cacheFilePath(game, leagueSlug) {
  if (!isValidGame(game)) throw new Error(`Invalid game: ${String(game)}`);
  const safeLeague = String(leagueSlug).replace(/[^a-z0-9_-]/gi, '_');
  return path.join(CACHE_DIR, `${game}_${safeLeague}_economy.json`);
}

function readCache(game, leagueSlug) {
  const file = cacheFilePath(game, leagueSlug);
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    console.error(`Failed to read ${game}/${leagueSlug} cache:`, err);
  }
  return {};
}

/** Read-modify-write a single category into the cache, re-reading fresh each time so a
 * concurrent writer (see fetchLocks below) can't have its update clobbered by a stale snapshot.
 * Categories are stored as { items, fetchedAt } so the UI can show "updated X ago" per section. */
function writeCategoryToCache(game, leagueSlug, category, items) {
  ensureCacheDir();
  const current = readCache(game, leagueSlug);
  // A throttled/failed poe.ninja response comes back as an empty list, not an error. Never let that
  // blank a category that already has data — keep the old rows (and their fetchedAt) instead.
  const existing = current[category];
  if (Array.isArray(items) && items.length === 0 && existing && Array.isArray(existing.items) && existing.items.length > 0) return;
  current[category] = { items, fetchedAt: Date.now() };
  fs.writeFileSync(cacheFilePath(game, leagueSlug), JSON.stringify(current, null, 2));
}

/** Write the league's currency exchange-rate table under the reserved `__meta` key, so the
 * renderer can convert any item's `amount`/`unit` into the user's preferred display currency
 * without a separate IPC round trip. Renderers must skip `__meta` when iterating categories. */
function writeRatesToCache(game, leagueSlug, rates) {
  ensureCacheDir();
  const current = readCache(game, leagueSlug);
  // Unknown/empty tables (throttled response) must never replace a populated one — mirrors the
  // writeCategoryToCache empty-guard.
  const isUsable = (r) => !!(r && r.primary && r.rates && Object.keys(r.rates).length > 0);
  if (!isUsable(rates) && current.__meta && isUsable(current.__meta.rates)) return;
  if (!rates) return;
  current.__meta = { rates, updatedAt: Date.now() };
  fs.writeFileSync(cacheFilePath(game, leagueSlug), JSON.stringify(current, null, 2));
}

/** Write the live-discovered category list under the reserved `__categories` key, alongside the
 * cumulative `seen` slug set and the recent `added` list (see lib/category-diff.js — the first
 * discovery seeds `seen` silently, later new slugs become `added`). Returns the written entry. */
function writeCategoriesToCache(game, leagueSlug, categories) {
  ensureCacheDir();
  const current = readCache(game, leagueSlug);
  current.__categories = mergeCategoryDiscovery(current.__categories, categories);
  fs.writeFileSync(cacheFilePath(game, leagueSlug), JSON.stringify(current, null, 2));
  return current.__categories;
}

/**
 * The category list the sidebar shows and the background fetch iterates. lib/categories.js's
 * committed, curated-from-live map is the immediate baseline — a packaged build's first launch
 * must not block the sidebar/fetch loop on a scrape that can take ~20s and can fail — while
 * lib/category-discovery.js's live scrape runs (blocking, if a previous discovery already exists
 * and has gone stale) or in the background (fire-and-forget, on a true first launch) to override
 * it once poe.ninja is confirmed reachable. Re-scrapes at most once per CATEGORY_DISCOVERY_TTL_MS
 * per game+league. Returns { categories: [{slug, label}], discoveredAt, isFallback }.
 */
async function getLiveCategories(gameKey, leagueSlug) {
  const cached = readCache(gameKey, leagueSlug).__categories;
  const isFresh = cached && Date.now() - cached.discoveredAt < CATEGORY_DISCOVERY_TTL_MS;

  if (isFresh) return { ...cached, isFallback: false };

  if (!cached) {
    // True first launch (or the scrape has never once succeeded for this game+league) — return
    // the committed list right away instead of making the caller wait on the scrape, and let the
    // scrape run in the background to populate __categories for next time.
    discoverCategories(gameKey, leagueSlug)
      .then((discovered) => {
        if (discovered) writeCategoriesToCache(gameKey, leagueSlug, discovered);
      })
      .catch((err) => console.error(`background discoverCategories(${gameKey}/${leagueSlug}) failed:`, err.message));

    const fallback = getCategories(gameKey).map((slug) => ({ slug, label: null }));
    return { categories: fallback, discoveredAt: null, isFallback: true };
  }

  // A discovery exists but has gone stale (past the TTL) — re-scrape now; a previously-successful
  // scrape means poe.ninja is likely reachable, so blocking here is worth it for accuracy.
  const discovered = await discoverCategories(gameKey, leagueSlug);
  if (discovered) {
    const written = writeCategoriesToCache(gameKey, leagueSlug, discovered);
    return { ...written, isFallback: false };
  }
  return { ...cached, isFallback: false };
}

// ── League cache (slug -> displayName, needed by the API but not present in poe.ninja URLs) ──

const leagueDisplayNames = { poe1: new Map(), poe2: new Map() };

async function loadLeagues(gameKey) {
  const leagues = await ninjaApi.getLeagues(gameKey);
  leagueDisplayNames[gameKey] = new Map(leagues.map((l) => [l.slug, l.displayName]));
  return leagues;
}

function resolveDisplayName(gameKey, leagueSlug) {
  return leagueDisplayNames[gameKey].get(leagueSlug) || leagueSlug;
}

// ── Main window ────────────────────────────

// Base content size at 100% UI scale — also used by the set-ui-scale IPC handler below so the
// window itself grows/shrinks with the zoom factor instead of just clipping scaled-up content.
const BASE_WINDOW_WIDTH = 720;
const BASE_WINDOW_HEIGHT = 720;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: BASE_WINDOW_WIDTH,
    height: BASE_WINDOW_HEIGHT,
    minWidth: 560,
    minHeight: 500,
    titleBarStyle: 'default',
    // The packaged app gets its taskbar/dock icon for free from the exe's embedded resource
    // (set via package.json's build.win/mac/linux.icon) — this option is what makes dev mode
    // (`npx electron . --dev`, unpackaged) show the same icon instead of Electron's default.
    icon: path.join(__dirname, 'assets/ninja-quick-icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer/index.html'));
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== pathToFileURL(path.join(__dirname, 'renderer/index.html')).href) e.preventDefault();
  });

  // Gated on !app.isPackaged (not just the --dev flag) so a stray argv flag can't open DevTools
  // in a shipped build.
  if (!app.isPackaged && process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools();
  }

  // Minimize to tray instead of quitting — a background price-check tool is only useful if
  // closing the window doesn't kill it. Only a real quit (tray menu, before-quit) bypasses this.
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  // Null out the reference once the window is actually gone (real quit), not just hidden — a
  // background fetch loop (runFullFetch) can still be mid-flight during shutdown, and its next
  // sendProgress() call must be able to tell the window is gone rather than call methods on a
  // destroyed BrowserWindow object (which throws "Object has been destroyed").
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function toggleWindow() {
  if (!mainWindow) return;
  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    mainWindow.show();
    mainWindow.focus();
  }
}

function createTray() {
  tray = new Tray(path.join(__dirname, 'assets/tray-icon.png'));
  tray.setToolTip('ninja-quick');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show/Hide', click: toggleWindow },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ])
  );
  tray.on('click', toggleWindow);
}

// Electron ships a default application menu (File/Edit/View/Window/Help) automatically unless
// something else calls Menu.setApplicationMenu — this app never had, so this is the first time
// the menu is actually customized. Standard roles (appMenu/fileMenu/editMenu/viewMenu/windowMenu)
// keep the usual platform-appropriate boilerplate (Cmd+Q, Reload, Toggle DevTools, etc.) for free;
// only the Help menu is custom, showing a renderer-rendered About modal (matching the app's own
// showPromptModal/showConfirmModal style) instead of a native OS About panel, so it looks the same
// on every platform and can include a live GitHub link.
function createAppMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        {
          label: 'About ninja-quick',
          click: () => {
            if (!mainWindow) return;
            if (!mainWindow.isVisible()) mainWindow.show();
            mainWindow.focus();
            mainWindow.webContents.send('show-about');
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function setHotkeyEnabled(enabled) {
  if (enabled === hotkeyRegistered) return hotkeyRegistered;
  if (enabled) {
    hotkeyRegistered = globalShortcut.register(HOTKEY, toggleWindow);
    if (!hotkeyRegistered) console.error(`Failed to register global hotkey ${HOTKEY} — likely already in use by another app`);
  } else {
    globalShortcut.unregister(HOTKEY);
    hotkeyRegistered = false;
  }
  return hotkeyRegistered;
}

// A second launch attempt (user double-clicks the exe again) should just surface the existing
// window instead of starting a competing process — requestSingleInstanceLock() above already
// stopped the second process from getting this far in itself, this handles the first process's
// side of that handoff.
app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

// ── Auto-update ────────────────────────────
//
// Only relevant for a packaged build — a dev run has no update feed to check and isPackaged
// gating keeps `npx electron . --dev` from ever hitting the network for this. Unsigned builds:
// this works on Windows/Linux out of the box; macOS auto-update is blocked by Gatekeeper until
// the app is code-signed & notarized (see README's signing section) — checkForUpdates() there
// will just fail silently, which is fine, not a bug.
//
// Re-checking every 4 hours means a long-running instance (left open for days) still notices a
// new release without needing a restart — a one-time startup check alone can't do that. Once an
// update has actually been downloaded, the user already has a restart prompt (see the
// 'update-downloaded' toast wiring in renderer.js), so there's no reason to keep re-checking/
// re-downloading until they act on it or relaunch.
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
let updateReadyToInstall = false;

// ── "What's new" release notes ──────────────
//
// electron-builder bakes build/release-notes.md (see scripts/extract-release-notes.js) into the
// GitHub release + latest*.yml; electron-updater hands it back as info.releaseNotes — a string (the
// GitHub provider serves it as HTML) or a ReleaseNoteInfo[] ({version, note}) — or null. It is REMOTE
// text, so it's flattened to plain text here and the renderer only ever uses textContent on it.

// <<normalizeReleaseNotes>>
// Output is structured plain text, one item per line: "# vX.Y.Z" = a version heading, "## text" = a
// section heading, "- text" = a bullet, anything else = a paragraph. Inline bold survives as **text**.
// Every other tag is dropped and entities decoded; the renderer builds DOM nodes from these lines.
function normalizeReleaseNotes(raw) {
  if (raw === null || raw === undefined) return '';
  if (Array.isArray(raw)) {
    return raw
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return normalizeReleaseNotes(entry);
        const body = normalizeReleaseNotes(entry.note);
        if (!body) return '';
        return entry.version ? `# v${String(entry.version).replace(/^v/i, '')}\n${body}` : body;
      })
      .filter(Boolean)
      .join('\n\n');
  }
  if (typeof raw !== 'string') return '';
  let text = raw
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<li\b[^>]*>[\s\S]*?<\/li\s*>/gi, (li) => li.replace(/<br\s*\/?>\s*/gi, ' ')) // wrapped bullet text
    .replace(/<\/?(strong|b)\b[^>]*>/gi, '**')
    .replace(/<h[1-6]\b[^>]*>/gi, '\n## ')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|ul|ol|tr)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  text = text
    .replace(/&#(\d+);/g, (m, n) => { const c = Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; })
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => { const c = parseInt(h, 16); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; })
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (m, name) => entities[name]);
  text = text
    .split('\n')
    .map((line) => line
      .replace(/[ \t]+/g, ' ')
      .trim()
      .replace(/^#{2,6}\s+/, '## ')
      .replace(/^([-•]|\*(?!\*))\s+/, '- '))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // Fold hard-wrapped continuation lines (<br>- or markdown-wrapped) into the bullet above them.
  const folded = [];
  for (const line of text.split('\n')) {
    const prev = folded[folded.length - 1];
    if (line && !/^(- |#)/.test(line) && prev && prev.startsWith('- ')) folded[folded.length - 1] = prev + ' ' + line;
    else folded.push(line);
  }
  text = folded.join('\n');
  return text.length > 20000 ? text.slice(0, 20000).trimEnd() + '…' : text;
}
// <</normalizeReleaseNotes>>

function pendingWhatsNewPath() {
  return path.join(app.getPath('userData'), 'pending-whats-new.json');
}

/** The GitHub releases page for this repo, derived from package.json's build.publish (never hardcoded). */
function repoUrl() {
  try {
    const pub = require('./package.json').build.publish;
    return `https://github.com/${pub.owner}/${pub.repo}`;
  } catch {
    return null;
  }
}

function initAutoUpdater() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  // Every version between the user's and the new one (GitHub provider returns ReleaseNoteInfo[]).
  autoUpdater.fullChangelog = true;
  const sendToRenderer = (channel, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  };
  autoUpdater.on('update-downloaded', (info) => {
    updateReadyToInstall = true;
    const payload = { version: info && info.version ? String(info.version) : '', notes: normalizeReleaseNotes(info && info.releaseNotes) };
    try {
      fs.writeFileSync(pendingWhatsNewPath(), JSON.stringify(payload));
    } catch (err) {
      console.error('Could not persist pending what\'s-new notes:', err.message);
    }
    sendToRenderer('update-downloaded', payload);
  });
  // macOS can't auto-install while unsigned (see README) — still tell the user what's new, with a
  // Download button that opens the releases page.
  autoUpdater.on('update-available', (info) => {
    if (process.platform !== 'darwin') return;
    sendToRenderer('update-available', {
      version: info && info.version ? String(info.version) : '',
      notes: normalizeReleaseNotes(info && info.releaseNotes),
      url: repoUrl() ? `${repoUrl()}/releases/latest` : null,
    });
  });
  autoUpdater.on('error', (err) => {
    console.error('autoUpdater error:', err.message);
  });

  const check = () => autoUpdater.checkForUpdates().catch((err) => console.error('checkForUpdates failed:', err.message));
  check();
  setInterval(() => {
    if (!updateReadyToInstall) check();
  }, UPDATE_CHECK_INTERVAL_MS);
}

// First launch after an update: returns the notes saved when that update downloaded — once. Only
// when the saved version is the one now running (otherwise the update hasn't been applied yet).
ipcMain.handle('get-whats-new', () => {
  const file = pendingWhatsNewPath();
  try {
    const pending = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!pending || pending.version !== app.getVersion()) return null;
    fs.unlinkSync(file);
    return { version: pending.version, notes: typeof pending.notes === 'string' ? pending.notes : '' };
  } catch {
    return null;
  }
});

ipcMain.handle('restart-to-update', () => {
  autoUpdater.quitAndInstall();
});

// ── Web-request debug window ────────────────
//
// A developer/support tool: a separate window that lists every HTTP request the app process makes
// — the poe.ninja JSON API calls (lib/ninja-api.js's net.request), the hidden category-discovery
// BrowserWindow's page loads, the electron-updater GitHub feed, and any other host (wiki included,
// were it ever hit at runtime). Capture is host-agnostic on purpose. It's driven off
// session.defaultSession.webRequest, which — verified — observes main-process net.request too, not
// just renderer traffic, so it's the one place that sees ALL of it.
//
// Attach-on-open / detach-on-close: the listeners (and the per-request work) exist only while the
// window is open, so the feature is genuinely zero-overhead when off, and "capture starts when I
// open it" is the normal debug-tool semantic. Each open is a fresh capture session.

let debugWindow = null;
let debugReady = false; // the window's webContents has finished loading and can receive sends
let debugEvents = []; // this session's events (start/end), replayed to the window as a seed on load
const debugPending = new Map(); // request id -> { startedAt } to compute duration on completion
const DEBUG_EVENT_CAP = 3000;

function pushDebugEvent(evt) {
  debugEvents.push(evt);
  if (debugEvents.length > DEBUG_EVENT_CAP) debugEvents.shift();
  if (debugReady && debugWindow && !debugWindow.isDestroyed()) {
    debugWindow.webContents.send('debug-request', evt);
  }
}

function contentLength(headers) {
  if (!headers) return null;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === 'content-length') {
      const raw = Array.isArray(headers[key]) ? headers[key][0] : headers[key];
      const n = parseInt(raw, 10);
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

function attachRequestCapture() {
  const wr = session.defaultSession.webRequest;
  const filter = { urls: ['*://*/*'] };

  // onBeforeRequest is a blocking listener (must call the callback) — it fires earliest and for
  // every request including cache hits, giving us the method/url/type the moment it starts.
  wr.onBeforeRequest(filter, (details, callback) => {
    debugPending.set(details.id, { startedAt: Date.now() });
    pushDebugEvent({
      phase: 'start',
      id: details.id,
      method: details.method,
      url: details.url,
      resourceType: details.resourceType,
      startedAt: Date.now(),
    });
    callback({});
  });

  wr.onCompleted(filter, (details) => {
    const started = debugPending.get(details.id);
    debugPending.delete(details.id);
    pushDebugEvent({
      phase: 'end',
      id: details.id,
      status: details.statusCode,
      statusLine: details.statusLine,
      fromCache: details.fromCache,
      size: contentLength(details.responseHeaders),
      endedAt: Date.now(),
      durationMs: started ? Date.now() - started.startedAt : null,
    });
  });

  wr.onErrorOccurred(filter, (details) => {
    const started = debugPending.get(details.id);
    debugPending.delete(details.id);
    pushDebugEvent({
      phase: 'end',
      id: details.id,
      error: details.error,
      endedAt: Date.now(),
      durationMs: started ? Date.now() - started.startedAt : null,
    });
  });
}

function detachRequestCapture() {
  // Passing null removes the single listener each event allows — nothing else uses webRequest.
  const wr = session.defaultSession.webRequest;
  wr.onBeforeRequest(null);
  wr.onCompleted(null);
  wr.onErrorOccurred(null);
  debugPending.clear();
}

function createDebugWindow() {
  debugReady = false;
  debugEvents = [];
  debugWindow = new BrowserWindow({
    width: 900,
    height: 600,
    title: 'ninja-quick — Web Requests',
    backgroundColor: '#12100c',
    icon: path.join(__dirname, 'assets/ninja-quick-icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'renderer/debug-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  debugWindow.setMenuBarVisibility(false);
  debugWindow.loadFile(path.join(__dirname, 'renderer/debug.html'));
  debugWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  debugWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== pathToFileURL(path.join(__dirname, 'renderer/debug.html')).href) e.preventDefault();
  });

  // Requests can be captured before the page is ready to receive them — replay the buffer once it
  // has loaded, then stream live (pushDebugEvent gates live sends on debugReady).
  debugWindow.webContents.on('did-finish-load', () => {
    debugReady = true;
    if (!debugWindow || debugWindow.isDestroyed()) return;
    debugWindow.webContents.send('debug-seed', debugEvents.slice());
  });

  attachRequestCapture();

  debugWindow.on('closed', () => {
    detachRequestCapture();
    debugWindow = null;
    debugReady = false;
    debugEvents = [];
  });
}

ipcMain.handle('toggle-request-debug', () => {
  if (debugWindow && !debugWindow.isDestroyed()) {
    debugWindow.close();
    return false;
  }
  createDebugWindow();
  return true;
});

ipcMain.handle('is-request-debug-open', () => !!(debugWindow && !debugWindow.isDestroyed()));

// The debug window's "Clear" button empties the shared buffer too, so a later seed doesn't refill.
ipcMain.on('debug-clear', () => {
  debugEvents = [];
});

// ── Init ───────────────────────────────────

app.whenReady().then(() => {
  createWindow();
  createTray();
  createAppMenu();
  initAutoUpdater();
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  // With minimize-to-tray, this normally only fires on a real quit (mainWindow.destroy() or
  // platform-specific teardown) — window "close" no longer reaches here, it's intercepted above.
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
  else mainWindow.show();
});

// ── IPC Handlers ───────────────────────────

// Backs the About modal — app.getVersion() reflects package.json's version (or the packaged
// app's version resource once built), so this never drifts out of sync with an actual release.
ipcMain.handle('get-app-info', () => ({
  name: app.getName(),
  version: app.getVersion(),
}));

ipcMain.handle('get-cached-data', (_event, gameKey, leagueSlug) => {
  if (!isValidGame(gameKey) || !leagueSlug) return {};
  return readCache(gameKey, leagueSlug);
});

// Static, committed mechanic->drops map for the Mechanic Rewards view (see lib/mechanic-drops.js).
// No network cost — the renderer ranks/joins it against already-cached economy data itself.
ipcMain.handle('get-mechanic-map', (_event, gameKey) => (isValidGame(gameKey) ? getMechanicMap(gameKey) : null));

ipcMain.handle('get-leagues', async (_event, gameKey) => {
  if (!isValidGame(gameKey)) return [];
  try {
    return await loadLeagues(gameKey);
  } catch (err) {
    console.error(`get-leagues(${gameKey}) failed:`, err.message);
    return [];
  }
});

ipcMain.handle('get-live-categories', async (_event, gameKey, leagueSlug) => {
  if (!isValidGame(gameKey) || !leagueSlug) return { categories: [], discoveredAt: null, isFallback: true };
  try {
    return await getLiveCategories(gameKey, leagueSlug);
  } catch (err) {
    console.error(`get-live-categories(${gameKey}/${leagueSlug}) failed:`, err.message);
    return { categories: getCategories(gameKey).map((slug) => ({ slug, label: null })), discoveredAt: null, isFallback: true };
  }
});

// One in-flight full-refresh promise per game+league — a second start-fetch request for the
// same game+league (manual refresh, the 12h timer) joins the existing run instead of racing it.
// Keying by league (not just game) also means switching leagues starts its own independent fetch
// instead of silently reusing — and discarding — whatever the previous league's fetch was doing.
const fetchLocks = {};

ipcMain.handle('start-fetch', (_event, gameKey, leagueSlug, priority) => {
  if (!isValidGame(gameKey)) return Promise.resolve({ error: 'Invalid game' });
  if (!leagueSlug) return Promise.resolve({ error: 'No league set' });
  const lockKey = `${gameKey}:${leagueSlug}`;
  if (fetchLocks[lockKey]) return fetchLocks[lockKey];

  const run = runFullFetch(gameKey, leagueSlug, Array.isArray(priority) ? priority : []).finally(() => {
    fetchLocks[lockKey] = null;
  });
  fetchLocks[lockKey] = run;
  return run;
});

ipcMain.handle('fetch-category', async (_event, gameKey, leagueSlug, cat) => {
  if (!isValidGame(gameKey)) return { error: 'Invalid game' };
  try {
    const league = resolveDisplayName(gameKey, leagueSlug);
    const items = await ninjaApi.fetchCategory(gameKey, league, cat);
    writeCategoryToCache(gameKey, leagueSlug, cat, items);
    return { success: true, count: items.length };
  } catch (err) {
    return { error: err.message };
  }
});

// Whitelisted external hosts: poe.ninja (item pages), pathofexile.com (the official trade site —
// the "open on trade" row action) and this repo's own GitHub page (About / update Download). Anything else is silently ignored (never open arbitrary URLs).
ipcMain.handle('open-external', (_event, url) => {
  const repo = repoUrl();
  if (
    typeof url === 'string' &&
    (/^https:\/\/(www\.)?(poe\.ninja|pathofexile\.com)\//.test(url) || (repo && (url === repo || url.startsWith(repo + '/'))))
  ) {
    shell.openExternal(url);
  }
});

// Companion to the renderer's webFrame.setZoomFactor (preload.js) — a page zoom alone scales
// content but not the window, so anything past 100% would just clip against the fixed 720x720
// frame. Resizing the window's content area by the same factor is what actually makes "change
// scale" mean "fit all" rather than "scale and clip."
ipcMain.handle('set-ui-scale', (event, factor) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || typeof factor !== 'number' || factor <= 0) return null;
  win.setContentSize(Math.round(BASE_WINDOW_WIDTH * factor), Math.round(BASE_WINDOW_HEIGHT * factor));
  return win.getContentSize();
});

// Settings → "Clear cache". Reuses CACHE_DIR/ensureCacheDir (the package.json `clean-cache` script
// duplicates this path standalone since it runs outside Electron with no `app` access — this is
// the one place the running app itself can delete its own cache).
ipcMain.handle('clear-cache', () => {
  try {
    if (fs.existsSync(CACHE_DIR)) {
      for (const file of fs.readdirSync(CACHE_DIR)) {
        // recursive:true in case the cache layout ever grows a subdirectory — force:true alone
        // only suppresses "already gone" errors, not a real lock (e.g. AV scanning a freshly
        // written file, or a background fetch still writing to it).
        fs.rmSync(path.join(CACHE_DIR, file), { recursive: true, force: true });
      }
    }
    ensureCacheDir();
  } catch (err) {
    throw new Error(`Failed to clear cache: ${err.message}`);
  }
});

// The renderer owns all preference persistence (localStorage) — it tells main.js what to
// register on startup and whenever the user flips the setting, rather than main.js keeping its
// own separate settings store.
ipcMain.handle('set-hotkey-enabled', (_event, enabled) => {
  return setHotkeyEnabled(!!enabled);
});

// ── Data Fetching ──────────────────────────

async function runFullFetch(gameKey, leagueSlug, priority = []) {
  const league = resolveDisplayName(gameKey, leagueSlug);
  // Live-discovered list (falls back to the static one) — a newly-added category should actually
  // get its data fetched, not just show up as a sidebar entry with nothing behind it.
  const { categories: liveCategories } = await getLiveCategories(gameKey, leagueSlug);
  let categories = liveCategories.map((c) => c.slug);
  // Favorited categories first (only those that exist in the list); everything else keeps its order.
  if (priority.length > 0) {
    const first = priority.filter((s, i) => priority.indexOf(s) === i && categories.includes(s));
    categories = [...first, ...categories.filter((s) => !first.includes(s))];
  }
  const staggerMs = Math.max(MIN_STAGGER_MS, FULL_REFRESH_SPREAD_MS / categories.length);

  try {
    const rates = await ninjaApi.getExchangeRates(gameKey, league);
    writeRatesToCache(gameKey, leagueSlug, rates);
  } catch (err) {
    console.error(`getExchangeRates failed for ${gameKey}/${league}:`, err.message);
  }

  for (let i = 0; i < categories.length; i++) {
    const cat = categories[i];
    try {
      const items = await ninjaApi.fetchCategory(gameKey, league, cat);
      writeCategoryToCache(gameKey, leagueSlug, cat, items);
      sendProgress(gameKey, leagueSlug, cat, i + 1, categories.length, `ok (${items.length} items)`);
    } catch (err) {
      console.error(`fetchCategory error ${gameKey}/${cat}:`, err.message);
      sendProgress(gameKey, leagueSlug, cat, i + 1, categories.length, err.message);
    }

    if (i < categories.length - 1) {
      await new Promise((r) => setTimeout(r, staggerMs));
    }
  }

  return { success: true, categories: categories.length };
}

// ── Event helpers ──────────────────────────

function sendProgress(gameKey, leagueSlug, category, current, total, status) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('fetch-progress', { gameKey, leagueSlug, category, current, total, status });
}
