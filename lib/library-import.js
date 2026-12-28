// Import a user's finished public games into the local review Library. The importer only gathers
// PGNs and opens them through the ordinary analysis/save path; it never edits account identity.
import {createRecentGamesPager, isValidUsername} from "../recent-games.js";
import {importRoom, displacedBy, LIBRARY_LIMIT} from "./library-capacity.js";

export const IMPORT_RANGES = [
  {id: "last10", label: "Last 10 games", count: 10},
  {id: "last25", label: "Last 25 games", count: 25},
  {id: "last50", label: "Last 50 games", count: 50},
  {id: "last100", label: "Last 100 games", count: 100},
  {id: "week", label: "Past 7 days", days: 7},
  {id: "month", label: "Past 30 days", days: 30},
  {id: "quarter", label: "Past 3 months", days: 91},
  {id: "year", label: "This year", year: true},
];
export const IMPORT_DEPTHS = [8, 10, 12, 14, 16, 18, 20, 22];
export const IMPORT_BUILDS = [
  {id: "nnue", label: "Stockfish 18 NNUE"},
  {id: "sf19full", label: "Stockfish 19 Full"},
  {id: "sf19lite", label: "Stockfish 19 Lite"},
  {id: "native19", label: "Stockfish 19 (Native)"},
];
export const IMPORT_WORKERS = [1, 2, 3, 4, 5, 6, 7, 8];
export const IMPORT_HASHES = [16, 32, 64, 128, 256];
const isIntIn = (value, lo, hi) => Number.isInteger(value) && value >= lo && value <= hi;
const isBuild = id => IMPORT_BUILDS.some(build => build.id === id);

/** The engine profile an import runs with: the user's Engine settings, overridden by valid choices. */
export function importEngineProfile(settings = {}, choice = {}) {
  const pick = (key, valid, fallback) => valid(choice[key]) ? choice[key] : valid(settings[key]) ? settings[key] : fallback;
  return {
    enginePath: pick("enginePath", isBuild, "nnue"),
    engineDepth: pick("engineDepth", v => isIntIn(v, 8, 22), 16),
    engineWorkers: pick("engineWorkers", v => isIntIn(v, 1, 8), null),
    engineHash: pick("engineHash", v => isIntIn(v, 16, 256), 16),
    sf19FastEstimate: pick("sf19FastEstimate", v => typeof v === "boolean", false),
  };
}
export const IMPORT_LIMIT = LIBRARY_LIMIT;
export const IMPORT_STORE_KEY = "libraryImport:v1";
export const SPEED_STORE_KEY = "analysisSpeed:v1";
const DEFAULT_GAP_MS = 500;
const GAME_OVERHEAD_MS = 1500;
const ENGINE_RETRY_DELAYS_MS = [3000, 10000, 30000];
const ENGINE_FAIL_STREAK = 3;
const SITES = {chesscom: "Chess.com", lichess: "Lichess"};
const rangeById = id => IMPORT_RANGES.find(range => range.id === id) || IMPORT_RANGES[0];

export function rangeSince(range, now = new Date()) {
  if (range.year) return Date.UTC(now.getUTCFullYear(), 0, 1) / 1000;
  return range.days ? Math.floor(now.getTime() / 1000) - range.days * 86400 : 0;
}

export function pliesOf(pgn) {
  let text = String(pgn || "").replace(/^\s*\[[^\]]*\]\s*$/gm, " ");
  text = text.replace(/\{[^}]*\}/g, " ").replace(/;[^\n]*/g, " ");
  for (let prev = ""; prev !== text;) { prev = text; text = text.replace(/\([^()]*\)/g, " "); }
  return text.replace(/\$\d+/g, " ").replace(/\d+\.(\.\.)?/g, " ").split(/\s+/)
    .filter(token => token && !/^(1-0|0-1|1\/2-1\/2|½-½|\*)$/.test(token)).length;
}

export function libraryIds(library = []) {
  const ids = new Set();
  for (const record of library) {
    if (record?.id) ids.add(String(record.id));
    if (record?.meta?.gameId) ids.add(String(record.meta.gameId));
  }
  return ids;
}

/** Import ownership records that this game's player matched the explicit import handle; it does not
 * set the device account or the review's playerKnown identity claim. */
export function importPayload(game, account, engine) {
  const profile = engine && typeof engine === "object" ? engine : {engineDepth: Number(engine)};
  const depth = profile.engineDepth;
  const isBlack = String(game.black || "").toLowerCase() === String(account).toLowerCase();
  return {
    pgn: game.pgn,
    source: "import",
    ownerStatus: "owned",
    ownerSource: "explicit-import-account",
    meta: {
      gameId: String(game.gameId || game.meta?.gameId || ""),
      url: game.url || game.meta?.url || "",
      site: game.source || game.meta?.site || "",
      timeClass: game.timeClass || "",
      endTime: game.playedAt ? Math.floor(Date.parse(game.playedAt) / 1000) : 0,
      imported: true,
      playerKnown: false,
      myName: "",
      flip: isBlack,
      importDepth: Number(depth),
      ...(engine && typeof engine === "object" ? {importEngine: {...profile}} : {}),
    },
  };
}

const isSf19 = path => ["sf19lite", "sf19full", "native19"].includes(path);
const usesFixedSf19 = settings => isSf19(settings.enginePath) &&
  (settings.enginePath === "native19" || settings.sf19FastEstimate !== true);
export function speedKey(settings = {}) {
  const path = settings.enginePath || "nnue";
  return usesFixedSf19({...settings, enginePath: path}) ? `${path}:d22` : `${path}:d${Number(settings.engineDepth) || 16}`;
}
export function guessWorkerMs(settings = {}) {
  const path = settings.enginePath || "nnue";
  // Fork measurements/docs: exact depth-22 WASM reviews take about 10–20 min per 80-ply game;
  // the native helper takes about 1–2 min. Keep these per-position priors conservative but honest.
  if (usesFixedSf19({...settings, enginePath: path})) return path === "native19" ? 1100 : 10000;
  const depth = Number(settings.engineDepth) || 16;
  return Math.round(1600 * 1.45 ** (depth - 16));
}
export function workerMs(speeds, settings) {
  const sample = speeds?.[speedKey(settings)]?.ms;
  return Number.isFinite(sample) && sample > 0 ? sample : guessWorkerMs(settings);
}
export function recordSpeed(speeds, settings, {positions, ms, workers = 1}, now = Date.now()) {
  if (!(positions >= 8) || !(ms > 0)) return speeds;
  const sample = ms * Math.max(1, workers) / positions;
  const previous = speeds?.[speedKey(settings)]?.ms;
  const next = Number.isFinite(previous) ? previous * 0.6 + sample * 0.4 : sample;
  return {...speeds, [speedKey(settings)]: {ms: Math.round(next), at: now}};
}
export function estimateMs({games, plies, msPerWorker, workers = 1}) {
  return games ? (plies + games) * msPerWorker / Math.max(1, workers) + games * GAME_OVERHEAD_MS : 0;
}
export function approx(ms) {
  const mins = Math.round(ms / 60000);
  if (ms < 45000 || mins < 1) return "< 1 min";
  if (mins < 60) return `≈ ${mins} min`;
  const hours = Math.floor(mins / 60), rest = mins % 60;
  return rest ? `≈ ${hours} h ${rest} min` : `≈ ${hours} h`;
}

function gameEpoch(game) {
  const value = Date.parse(game.playedAt || "");
  return Number.isFinite(value) ? Math.floor(value / 1000) : 0;
}
function rowForImport(game) {
  if (!game?.pgn || !game.gameId || !/^(1-0|0-1|½-½|1\/2-1\/2)$/.test(game.result || "")) return null;
  const plies = pliesOf(game.pgn);
  return plies > 0 ? {...game, plies} : null;
}
function isAccountGame(game, account) {
  const name = String(account).toLowerCase();
  return String(game.white || "").toLowerCase() === name || String(game.black || "").toLowerCase() === name;
}

/** Page only as far back as needed, filtering duplicates and date-range boundaries before counting. */
export async function collectImportGames({account, site, rangeId, library = [], existingGame = null, room = null, signal, now = new Date(),
  createPager = createRecentGamesPager, fetchImpl = globalThis.fetch}) {
  if (!isValidUsername(account, site)) throw new Error(`Enter a valid ${SITES[site] || "chess site"} username.`);
  const range = rangeById(rangeId), since = rangeSince(range, now);
  const ids = libraryIds(library), found = [];
  const available = room == null ? importRoom(library) : Math.max(0, Number(room) || 0);
  const cap = Math.min(IMPORT_LIMIT + 1, Math.max(1, available + 1));
  const fetchWithSignal = (url, options = {}) => {
    if (signal?.aborted) return Promise.reject(new DOMException("The operation was aborted", "AbortError"));
    return fetchImpl(url, {...options, signal});
  };
  // The pager receives the abort-aware fetch adapter so Stop cancels an in-flight request too.
  const pages = createPager(account, site, {pageSize: 30, fetchImpl: fetchWithSignal});
  for (;;) {
    if (signal?.aborted) throw new DOMException("The operation was aborted", "AbortError");
    const {games, done} = await pages.loadMore();
    for (const game of games) {
      const epoch = gameEpoch(game);
      if (since && (!epoch || epoch < since)) continue;
      if (!isAccountGame(game, account)) continue;
      if (ids.has(String(game.gameId)) || ids.has(String(game.url)) || await existingGame?.(String(game.gameId))) continue;
      const row = rowForImport(game);
      if (row) found.push(row);
      if (found.length >= (range.count || cap)) break;
    }
    // Pages run newest first, so once one reaches past a date range every later page is outside it.
    const pastRange = since > 0 && games.some(game => { const epoch = gameEpoch(game); return epoch > 0 && epoch < since; });
    if (found.length >= (range.count || cap) || done || pastRange) break;
  }
  return found;
}

const makeOption = (doc, value, label) => {
  const option = doc.createElement("option"); option.value = String(value); option.textContent = label; return option;
};

/**
 * hooks: settings() (the saved Engine settings), workers(), nativeAvailable() (optional), library(), openGame(payload), progress(), savedId(), openSaved(id),
 * current(), restore(game), closeGame(), setOpen(open), and analysisDone/analysisFailed callbacks.
 */
export function createLibraryImport({el, storage, hooks, doc = globalThis.document}) {
  const win = doc.defaultView || globalThis;
  let phase = "idle", site = "", rangeId = IMPORT_RANGES[0].id, choice = importEngineProfile(hooks.settings()), native = null;
  let prefs = {accounts: {}}, speeds = {}, preview = null, previewController = null, previewTimer = null;
  let request = null, queue = [], index = 0, done = 0, failed = 0, waiter = null, loading = false;
  let ticker = null, message = "", startedAt = 0, previous = null, lastSavedId = null, stopping = false;
  let generation = 0, following = true, lastFollowed = null, lastProgress = 0, retryNote = "";

  const button = el("button", {type: "button", class: "lib-import-btn", "aria-expanded": "false", title: "Import finished games",
    onclick: toggleForm}, "Import");
  const sites = el("div", {class: "li-sites", role: "group", "aria-label": "Chess site"});
  for (const [key, label] of Object.entries(SITES)) {
    sites.append(el("button", {type: "button", "data-site": key, onclick: () => { site = key; chooseSite(); schedulePreview(0); }}, label));
  }
  const input = el("input", {class: "li-input", type: "text", maxlength: "30", autocomplete: "off", spellcheck: "false"});
  input.addEventListener("input", () => { prefs.accounts[site] = input.value.trim(); clearError(); schedulePreview(hooks.previewDelay ?? 400); });
  const rangeSelect = doc.createElement("select"); rangeSelect.className = "li-select"; rangeSelect.setAttribute("aria-label", "Game range");
  for (const range of IMPORT_RANGES) rangeSelect.append(makeOption(doc, range.id, range.label));
  rangeSelect.addEventListener("change", () => { rangeId = rangeSelect.value; schedulePreview(0); });
  const makeSelect = (label, onChange) => {
    const select = doc.createElement("select"); select.className = "li-select"; select.setAttribute("aria-label", label);
    select.addEventListener("change", () => { onChange(select.value); renderForm(); });
    return select;
  };
  const engineSelect = makeSelect("Engine", value => { choice.enginePath = value; });
  for (const build of IMPORT_BUILDS) engineSelect.append(makeOption(doc, build.id, build.label));
  const scoringSelect = makeSelect("Scoring", value => { choice.sf19FastEstimate = value === "fast"; });
  scoringSelect.append(makeOption(doc, "d22", "Depth 22 · public model (slow)"), makeOption(doc, "fast", "Fast estimate at review depth"));
  const depthSelect = makeSelect("Review depth", value => { choice.engineDepth = Number(value); });
  const workersSelect = makeSelect("Workers", value => { choice.engineWorkers = Number(value); });
  const hashSelect = makeSelect("Hash", value => { choice.engineHash = Number(value); });
  // A saved value outside the usual steps (depth 15, Hash 48) stays selectable.
  function fillNumbers(select, values, current, label) {
    const all = [...new Set([...values, current].filter(Number.isFinite))].sort((a, b) => a - b);
    if (select.options.length === all.length && [...select.options].every((o, i) => Number(o.value) === all[i])) return;
    select.replaceChildren(...all.map(value => makeOption(doc, value, label(value))));
  }
  const scoringField = el("label", {class: "li-field"}, el("span", {}, "Scoring"), scoringSelect);
  const depthField = el("label", {class: "li-field"}, el("span", {}, "Review depth"), depthSelect);
  const hashField = el("label", {class: "li-field"}, el("span", {}, "Hash"), hashSelect);
  const depthNote = el("small", {class: "li-depth-note"});
  const estimateValue = el("b"), estimateNote = el("span", {class: "li-est-note"});
  const estimate = el("div", {class: "li-est", role: "status"}, el("small", {}, "Time on this device"), estimateValue, estimateNote);
  const error = el("p", {class: "li-error", role: "alert", hidden: true});
  const warn = el("p", {class: "li-warn", hidden: true});
  const go = el("button", {type: "submit", class: "li-go"}, "Count games");
  const form = el("form", {class: "li-form", "aria-label": "Import games", onsubmit: event => { event.preventDefault(); start(); }},
    sites, input,
    el("label", {class: "li-field"}, el("span", {}, "Range"), rangeSelect),
    el("label", {class: "li-field"}, el("span", {}, "Engine"), engineSelect), scoringField, depthField,
    el("label", {class: "li-field"}, el("span", {}, "Workers"), workersSelect), hashField, depthNote,
    estimate, warn, error, go);

  const headline = el("span", {class: "li-head"});
  const stop = el("button", {type: "button", class: "li-stop", onclick: stopImport}, "Stop");
  const dismiss = el("button", {type: "button", class: "li-dismiss", onclick: () => setPhase("idle")}, "Close");
  const fill = el("i");
  const bar = el("div", {class: "li-bar", role: "progressbar", "aria-label": "Import progress", "aria-valuemin": "0", "aria-valuemax": "100"}, fill);
  const gameLabel = el("span", {class: "li-game"}), left = el("span", {class: "li-left"});
  const status = el("div", {class: "li-status", "aria-live": "polite"},
    el("div", {class: "li-line"}, headline, stop, dismiss), bar, el("div", {class: "li-sub"}, gameLabel, left));
  const panel = el("div", {class: "lib-import", id: "libraryImport", "data-state": "idle", "data-view": "form"},
    el("div", {class: "li-inner"}, form, status));
  panel.inert = true; panel.hidden = true;

  function clearError() { error.textContent = ""; error.hidden = true; input.removeAttribute("aria-invalid"); }
  function showError(text) { error.textContent = text; error.hidden = !text; input.toggleAttribute("aria-invalid", !!text); }
  function chooseSite() {
    sites.dataset.site = site;
    for (const node of sites.children) node.setAttribute("aria-pressed", String(node.dataset.site === site));
    input.placeholder = `${SITES[site]} username`;
    input.setAttribute("aria-label", input.placeholder);
    input.value = prefs.accounts[site] || "";
  }
  function previewKey() { return `${site}|${input.value.trim().toLowerCase()}|${rangeId}`; }
  function workerChoice() { return isIntIn(choice.engineWorkers, 1, 8) ? choice.engineWorkers : Math.max(1, Number(hooks.workers()) || 1); }
  function jobProfile() { return {...choice, engineWorkers: workerChoice()}; }
  function settingsForEstimate() { return {...hooks.settings(), ...jobProfile()}; }
  function engineNote() {
    const path = choice.enginePath, scope = " Applies only to these imports; your Engine settings stay unchanged.";
    if (path === "native19" && native === false) return "The native helper was not found, so these reviews would fall back to a bundled WASM build." + scope;
    if (path === "native19") return "Calibrated depth-22 search, about 1–2 min per game." + scope;
    if (usesFixedSf19(choice)) return "Calibrated depth-22 search on one WASM thread: about 10–20 min per game. Native or the fast estimate suits large imports." + scope;
    if (isSf19(path)) return "Fast estimate: the earlier accuracy and rating estimate at the chosen depth, not the depth-22 public model." + scope;
    return (choice.engineDepth === 16 && choice.engineHash === 16
      ? "Public Stockfish 18 accuracy model (depth 16, Hash 16 MB)."
      : "Outside depth 16 / Hash 16 MB, accuracy uses the earlier estimate.") + scope;
  }
  function renderEngineFields() {
    const fixed = usesFixedSf19(choice);
    for (const option of engineSelect.options) {
      if (option.value !== "native19") continue;
      const missing = native === false;
      option.textContent = IMPORT_BUILDS.find(build => build.id === "native19").label + (missing ? " · not installed" : "");
      option.disabled = missing && choice.enginePath !== "native19";
    }
    engineSelect.value = choice.enginePath;
    scoringField.hidden = !isSf19(choice.enginePath) || choice.enginePath === "native19";
    scoringSelect.value = choice.sf19FastEstimate ? "fast" : "d22";
    fillNumbers(depthSelect, IMPORT_DEPTHS, choice.engineDepth, value => String(value) + (value === 16 ? " · Recommended" : ""));
    depthSelect.value = String(choice.engineDepth); depthField.hidden = fixed;
    fillNumbers(workersSelect, IMPORT_WORKERS, workerChoice(), value => value === 1 ? "1 (single)" : `${value} parallel`);
    workersSelect.value = String(workerChoice());
    fillNumbers(hashSelect, IMPORT_HASHES, choice.engineHash, value => `${value} MB`);
    hashSelect.value = String(choice.engineHash); hashField.hidden = fixed;
    depthNote.textContent = engineNote();
  }
  function currentRoom() {
    if (typeof hooks.libraryRoom === 'function') return Math.max(0, Number(hooks.libraryRoom()) || 0);
    const library = hooks.library?.();
    return Array.isArray(library) ? importRoom(library) : 0;
  }
  function displacedCount(count) {
    if (typeof hooks.displaced === 'function') return Math.max(0, Number(hooks.displaced(count)) || 0);
    const library = hooks.library?.();
    return Array.isArray(library) ? displacedBy(library, count) : 0;
  }
  async function libraryForImport() {
    const library = await hooks.library?.();
    return Array.isArray(library) ? library : [];
  }
  function renderForm() {
    rangeSelect.value = rangeId;
    renderEngineFields();
    const ready = preview?.key === previewKey() && preview.status === "ready";
    const games = ready ? preview.games : [];
    const room = currentRoom();
    const queued = games.slice(0, room);
    const n = ready ? queued.length : (rangeById(rangeId).count || 0);
    const plies = ready ? queued.reduce((sum, row) => sum + row.plies, 0) : n * 80;
    estimateValue.textContent = ready && !n ? "Up to date" : n ? approx(estimateMs({games: n, plies, msPerWorker: workerMs(speeds, settingsForEstimate()), workers: workerChoice()})) : "—";
    estimateNote.textContent = preview?.key === previewKey() && preview.status === "loading" ? "Counting games…"
      : preview?.key === previewKey() && preview.status === "error" ? "Couldn’t count games; try again"
      : ready ? `${games.length > room ? `Newest ${room} fit` : `${n} new ${n === 1 ? "game" : "games"}`}${usesFixedSf19(choice) ? " · SF19 fixed depth 22" : ` · depth ${choice.engineDepth}`}`
      : rangeById(rangeId).count ? `${rangeById(rangeId).count} games of typical length` : "Enter a username to count games";
    const removed = ready ? displacedCount(queued.length) : 0;
    warn.textContent = games.length && !room ? "The library is full of owner or unidentified games; none will be deleted to make room." : removed
      ? `This import may remove up to ${removed} oldest games not identified as yours.` : "";
    warn.hidden = !warn.textContent;
    go.textContent = ready ? (n ? `Import ${n} ${n === 1 ? "game" : "games"}` : "Nothing new to import") : "Count games";
    go.disabled = (preview?.key === previewKey() && preview.status === "loading") || (ready && !n);
  }
  function abortPreview() { if (previewTimer) win.clearTimeout(previewTimer); previewTimer = null; previewController?.abort(); previewController = null; }
  function schedulePreview(delay = 0) {
    abortPreview(); preview = null; clearError();
    if (!isValidUsername(input.value, site)) { renderForm(); return; }
    const key = previewKey(), generationAtStart = generation;
    preview = {key, status: "loading"}; renderForm();
    previewTimer = win.setTimeout(async () => {
      const controller = new AbortController(); previewController = controller;
      try {
        const games = await collectImportGames({account: input.value.trim(), site, rangeId, library: await libraryForImport(),
          existingGame: hooks.hasGame, room: currentRoom(), signal: controller.signal, now: new Date(hooks.now()),
          createPager: hooks.createPager || createRecentGamesPager, fetchImpl: hooks.fetchImpl || globalThis.fetch});
        if (controller.signal.aborted || generationAtStart !== generation || key !== previewKey()) return;
        preview = {key, status: "ready", games, at: hooks.now()};
      } catch (cause) {
        if (controller.signal.aborted || generationAtStart !== generation || key !== previewKey()) return;
        preview = {key, status: "error", error: cause?.message || "Couldn’t load games."};
        showError(preview.error);
      }
      renderForm();
    }, delay);
  }
  async function loadPrefs() {
    try {
      const stored = await storage.get([IMPORT_STORE_KEY, SPEED_STORE_KEY, "recentUser:chesscom", "recentUser:lichess"]) || {};
      const saved = stored[IMPORT_STORE_KEY];
      // The form starts from the current Engine settings; the last import's choices win over them.
      choice = importEngineProfile(hooks.settings());
      if (saved && typeof saved === "object") {
        prefs = {accounts: {...(saved.accounts || {})}};
        if (SITES[saved.site]) site = saved.site;
        if (IMPORT_RANGES.some(range => range.id === saved.range)) rangeId = saved.range;
        const engine = saved.engine && typeof saved.engine === "object" ? saved.engine : {engineDepth: Number(saved.depth)};
        choice = importEngineProfile(hooks.settings(), engine);
      }
      for (const candidate of Object.keys(SITES)) {
        const recent = String(stored[`recentUser:${candidate}`] || "").trim();
        if (!prefs.accounts[candidate] && recent) prefs.accounts[candidate] = recent;
      }
      if (!SITES[site]) site = prefs.accounts.lichess ? "lichess" : prefs.accounts.chesscom ? "chesscom" : "lichess";
      if (stored[SPEED_STORE_KEY] && typeof stored[SPEED_STORE_KEY] === "object") speeds = stored[SPEED_STORE_KEY];
    } catch { /* importing must still work if optional preferences cannot be read */ }
  }
  async function toggleForm() {
    if (phase === "fetching" || phase === "running") return;
    if (phase === "form") { setPhase("idle"); return; }
    await loadPrefs();
    if (!SITES[site]) site = "lichess";
    chooseSite(); renderForm(); setPhase("form");
    // Whether the native helper is installed is only known after a probe; mark it when it answers.
    Promise.resolve(hooks.nativeAvailable?.()).then(available => {
      native = typeof available === "boolean" ? available : null;
      if (phase === "form") renderForm();
    }, () => {});
    schedulePreview(0);
    input.focus({preventScroll: true});
  }
  function setPhase(next) {
    phase = next; panel.dataset.state = next; panel.inert = next === "idle"; panel.hidden = next === "idle";
    if (next === "idle") hooks.setOpen(false);
    if (next !== "idle") panel.dataset.view = next === "form" ? "form" : "status";
    button.setAttribute("aria-expanded", String(next !== "idle")); button.classList.toggle("on", next !== "idle");
    if (next === "fetching" || next === "running") { if (!ticker) ticker = win.setInterval(renderStatus, 500); }
    else if (ticker) { win.clearInterval(ticker); ticker = null; }
    if (next !== "form") renderStatus();
  }
  function renderStatus() {
    if (phase === "idle" || phase === "form") return;
    const running = phase === "fetching" || phase === "running";
    stop.hidden = !running; stop.disabled = stopping; dismiss.hidden = running;
    if (phase === "fetching") { headline.textContent = "Counting games…"; bar.classList.add("busy"); gameLabel.textContent = `${SITES[site]} · ${input.value.trim()}`; left.textContent = ""; return; }
    bar.classList.remove("busy");
    if (phase === "done") {
      headline.replaceChildren(el("strong", {}, `${done} of ${queue.length}`), " reviewed");
      const pct = queue.length ? Math.round(100 * done / queue.length) : 0;
      fill.style.width = `${pct}%`; bar.setAttribute("aria-valuenow", String(pct));
      gameLabel.textContent = message; left.textContent = queue.length ? `took ${approx(hooks.now() - startedAt)}` : ""; return;
    }
    const current = queue[index], p = hooks.progress();
    const completed = p.pgn === current?.pgn ? Math.max(0, p.completed || 0) : 0;
    const totalPlies = queue.reduce((sum, row) => sum + row.plies, 0);
    const finishedPlies = queue.slice(0, index).reduce((sum, row) => sum + row.plies, 0);
    const pct = totalPlies ? Math.min(100, 100 * (finishedPlies + completed) / totalPlies) : 0;
    fill.style.width = `${pct.toFixed(1)}%`; bar.setAttribute("aria-valuenow", String(Math.round(pct)));
    headline.replaceChildren(el("strong", {}, `${done} of ${queue.length}`), " reviewed");
    if (stopping) { gameLabel.textContent = "Stopping…"; left.textContent = ""; return; }
    if (retryNote) { gameLabel.textContent = retryNote; left.textContent = `${Math.max(0, queue.length - index - 1)} games remaining`; return; }
    const row = current, opponent = row ? (String(row.black).toLowerCase() === input.value.trim().toLowerCase() ? row.white : row.black) : "";
    gameLabel.textContent = row ? `vs ${opponent} · ${Math.min(Math.ceil(row.plies / 2), Math.ceil(completed / 2))}/${Math.ceil(row.plies / 2)} moves` : "";
    left.textContent = `${Math.max(0, queue.length - index - 1)} games remaining`;
  }
  function saveSpeed(settings, run) {
    speeds = recordSpeed(speeds, settings, run, hooks.now());
    Promise.resolve(storage.set({[SPEED_STORE_KEY]: speeds})).catch(() => {});
  }
  async function start() {
    const account = input.value.trim();
    if (!isValidUsername(account, site)) { showError(`Enter a valid ${SITES[site]} username.`); input.focus(); return; }
    clearError(); prefs.accounts[site] = account;
    const profile = jobProfile();
    Promise.resolve(storage.set({[IMPORT_STORE_KEY]: {site, range: rangeId, depth: profile.engineDepth, engine: {...profile},
      accounts: {...prefs.accounts}}})).catch(() => {});
    abortPreview();
    const savedPreview = preview?.key === previewKey() && preview.status === "ready" && hooks.now() - preview.at < 5 * 60000 ? preview.games : null;
    request = new AbortController(); const signal = request.signal; generation++;
    queue = []; index = 0; done = 0; failed = 0; message = ""; stopping = false; lastSavedId = null;
    startedAt = hooks.now(); hooks.setOpen(true);
    let games = savedPreview;
    if (!games) {
      setPhase("fetching");
      try { games = await collectImportGames({account, site, rangeId, library: await libraryForImport(), existingGame: hooks.hasGame,
        room: currentRoom(), signal, now: new Date(hooks.now()), createPager: hooks.createPager || createRecentGamesPager,
        fetchImpl: hooks.fetchImpl || globalThis.fetch}); }
      catch (cause) {
        request = null; setPhase("form");
        if (!signal.aborted) showError(cause?.message || "Couldn’t load games. Check your connection and try again.");
        return;
      }
    }
    if (signal.aborted) return;
    const room = currentRoom();
    queue = games.slice(0, room);
    if (!queue.length) { request = null; message = games.length ? "The library is full of favorites." : "No new games in this range."; setPhase("done"); return; }
    previous = hooks.current();
    setPhase("running");
    let engineStreak = 0;
    for (index = 0; index < queue.length; index++) {
      if (signal.aborted) break;
      renderStatus();
      let result = await analyze(queue[index], account, profile);
      // A dead engine (killed helper, antivirus, a wedged process) is usually momentary, so the same
      // game is retried on a fresh engine after a pause instead of ending a 500-game import.
      const delays = hooks.engineRetryDelays ?? ENGINE_RETRY_DELAYS_MS;
      // A game whose own position killed two engines gets one more try only (that is a bad position,
      // not a bad moment) and then never counts toward "the engine is gone".
      for (let attempt = 0; result?.engine && attempt < (result.poisoned ? Math.min(1, delays.length) : delays.length) && !signal.aborted; attempt++) {
        retryNote = `Engine stopped; retrying (${attempt + 1}/${delays.length})…`; renderStatus();
        await new Promise(resolve => win.setTimeout(resolve, delays[attempt]));
        if (signal.aborted) break;
        result = await analyze(queue[index], account, profile);
      }
      retryNote = "";
      if (result?.engine && !signal.aborted) {
        // Still dead after every retry: skip this game, but a run of them means the engine is gone.
        if (!result.poisoned && ++engineStreak >= ENGINE_FAIL_STREAK) { message = `Stopped: ${result.fatal}`; break; }
        failed++;
      } else if (result === "done") { engineStreak = 0; done++; }
      else if (result?.engine) break;
      else if (result === "skipped") failed++;
      else if (result?.fatal) { message = `Stopped: ${result.fatal}`; break; }
      else { if (!signal.aborted) message = "Stopped because another game was opened."; break; }
      if (signal.aborted) break;
      if (index < queue.length - 1) {
        await new Promise(resolve => win.setTimeout(resolve, hooks.gap ?? DEFAULT_GAP_MS));
      }
    }
    const userStopped = signal.aborted;
    request = null; index = Math.min(index, queue.length);
    if (!message) message = userStopped ? "Stopped." : failed ? `${failed} game${failed === 1 ? "" : "s"} could not be reviewed.` : "All done.";
    stopping = false; setPhase("done");
    if (userStopped) {
      if (lastSavedId) await hooks.openSaved(lastSavedId);
      else if (previous) await hooks.restore(previous);
      else hooks.closeGame();
    }
  }
  function analyze(row, account, profile) {
    return new Promise(resolve => {
      let settled = false;
      const finish = result => { if (settled) return; settled = true; if (waiter?.finish === finish) waiter = null; resolve(result); };
      waiter = {pgn: row.pgn, finish};
      following = true; lastFollowed = null; lastProgress = 0;
      loading = true;
      Promise.resolve().then(() => hooks.openGame(importPayload(row, account, profile))).then(() => {
        loading = false;
        if (settled) return;
        const progress = hooks.progress();
        if (progress.pgn !== row.pgn) finish("stopped");
        else if (!progress.analyzing && progress.complete) finish("done");
        else if (!progress.analyzing && progress.error) finish({fatal: progress.error, engine: true});
      }, () => { loading = false; finish("skipped"); });
    });
  }
  function stopImport() {
    if (!request) { abortPreview(); return; }
    stopping = true; renderStatus(); request.abort(); waiter?.finish("stopped");
  }

  return {
    button, panel,
    pinned: () => phase === "fetching" || phase === "running",
    running: () => phase === "running",
    follow(idx, progress) {
      if (phase !== "running" || !waiter || loading || stopping) return null;
      const caughtUp = idx >= lastProgress;
      lastProgress = progress;
      if (!following) { if (!caughtUp) return null; following = true; }
      else if (lastFollowed != null && idx !== lastFollowed) { following = false; return null; }
      return progress;
    },
    followed(idx) { lastFollowed = idx; },
    analysisDone({pgn, positions, ms, workers, settings, saved}) {
      saveSpeed(settings, {positions, ms, workers});
      if (!waiter || waiter.pgn !== pgn) return;
      Promise.resolve(saved).then(ok => { if (ok) lastSavedId = hooks.savedId(); waiter?.finish(ok ? "done" : {fatal: "the review could not be saved; use Retry saving before continuing."}); },
        error => waiter?.finish({fatal: error?.message || "the review could not be saved."}));
    },
    analysisFailed({pgn, message: text, engine = false, poisoned = false}) { if (waiter?.pgn === pgn) waiter.finish({fatal: text || "the engine stopped.", engine, poisoned}); },
    gameReset() { if (waiter && !loading) waiter.finish("stopped"); },
    destroy() { request?.abort(); abortPreview(); if (ticker) win.clearInterval(ticker); },
  };
}
