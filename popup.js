// popup.js — UI logic. A module, so we can import the shared helper functions.
import { openAnalysisTab, analyzeActiveTab, reloadActiveAndAnalyze, isSupportedChessUrl } from "./analyze-flow.js";
import { findGameById, parseGameId, parseFlip, gameMeta } from "./chesscom.js";
import { parseLichessGameId, parseLichessFlip, fetchGamePgn as fetchLichessPgn } from "./lichess.js";
import { createRecentGamesPager, describeEntry, describeDetails, isValidUsername } from "./recent-games.js";
import { browserAPI } from "./browser-compat.js";
import { createTranslator, loadLanguage, DEFAULT_LANGUAGE, LANGUAGE_STORAGE_KEY, LANGUAGES, languageById } from "./lib/i18n/index.js";
import { createWorkspaceLocalization } from "./lib/i18n/workspace.js";

const $ = (id) => document.getElementById(id);
const statusEl = $("status");

function setStatus(msg, isError = false) {
  statusEl.textContent = msg || "";
  statusEl.classList.toggle("error", !!isError);
}

/* ---------------- Interface language ---------------- */

// The choice is stored under its own key (never inside `settings`, so a "Reset all …" button
// cannot touch it), applies at once, and other open tabs follow it through storage.onChanged.
// English needs no catalog; every string a catalog does not cover falls back to English.
// Translation happens on the rendered DOM (lib/i18n/workspace.js), so no string in this file
// needs wrapping — adding a catalog row is all a new string takes.
let localization = null, languageRequest = 0;
async function setPopupLanguage(id) {
  const request = ++languageRequest;
  const loaded = !id || id === DEFAULT_LANGUAGE || await loadLanguage(id);
  if (request !== languageRequest || (!loaded && !localization)) return;
  const translator = createTranslator(loaded ? id : DEFAULT_LANGUAGE);
  if (translator.hasWorkspace) localization ||= createWorkspaceLocalization(document.body);
  localization?.setLanguage(translator);
  const picker = $("languagePicker");
  if (picker && picker.value !== translator.language) picker.value = translator.language;
  const flag = $("languageFlag");
  if (flag) flag.src = `flags/${(languageById(translator.language) || languageById(DEFAULT_LANGUAGE)).flag}.svg`;
}

function initLanguage() {
  const picker = $("languagePicker");
  if (!picker) return;
  picker.replaceChildren(...LANGUAGES.map(lang => {
    const option = document.createElement("option");
    option.value = lang.id;
    option.textContent = lang.nativeName;
    return option;
  }));
  picker.addEventListener("change", () => {
    // Apply here as well as through storage.onChanged: a browser does not always deliver the
    // change to the context that wrote it, and applying twice is idempotent.
    void setPopupLanguage(picker.value);
    try { browserAPI.storage.local.set({ [LANGUAGE_STORAGE_KEY]: picker.value }); } catch {}
  });
  browserAPI.storage.onChanged?.addListener?.((changes, area) => {
    if (area === "local" && changes[LANGUAGE_STORAGE_KEY]) void setPopupLanguage(changes[LANGUAGE_STORAGE_KEY].newValue);
  });
  (async () => {
    try {
      const stored = await browserAPI.storage.local.get(LANGUAGE_STORAGE_KEY);
      await setPopupLanguage(stored[LANGUAGE_STORAGE_KEY]);
    } catch {
      await setPopupLanguage(DEFAULT_LANGUAGE);
    }
  })();
}

// A PGN has either header tags ([Event "…"]) or movetext (1. e4 …). Detect it FIRST, before any
// URL check: a chess.com/Lichess PGN export embeds the site URL in its [Site]/[Link] tags, so a
// substring test for "chess.com" would otherwise misroute the whole PGN into an archive lookup.
function looksLikePgn(s) {
  return /\[\s*\w+\s+"[^"]*"\s*\]/.test(s) || /\b1\.\s*[A-Za-z]/.test(s);
}

// A FEN is 8 ranks of piece data + side to move; castling/en-passant/clocks are optional, so we
// only require the first two fields to recognise one (the analysis page validates the rest).
function looksLikeFen(s) {
  const parts = s.trim().split(/\s+/);
  if (parts.length < 2 || !/^[wb]$/.test(parts[1])) return false;
  const ranks = parts[0].split("/");
  return ranks.length === 8 && ranks.every((r) => /^[pnbrqkPNBRQK1-8]+$/.test(r));
}

// Fill in any missing trailing fields so chess.js accepts the FEN, then wrap it in a header-only
// PGN — the analysis pipeline is PGN-based, and a no-move PGN with a [FEN] header sets the position.
function fenToPgn(s) {
  const [board, side = "w", castling = "-", ep = "-", half = "0", full = "1"] = s.trim().split(/\s+/);
  const fen = `${board} ${side} ${castling} ${ep} ${half} ${full}`;
  return `[SetUp "1"]\n[FEN "${fen}"]\n\n*`;
}

// The icon now uses a default_popup, so the popup opens on every click (pinned or in the overflow
// menu). On a chess game page it behaves like a one-click review — auto-analyzing the current game;
// anywhere else it shows the menu so you can paste a URL/PGN. The "Analyze this game" button re-runs
// the same flow.
async function runCurrentAnalysis() {
  const btn = $("analyzeCurrent");
  btn.disabled = true;
  setStatus("Fetching game …");
  try {
    // An empty field is fine: analyzeActiveTab auto-detects and saves the username.
    await analyzeActiveTab($("username").value.trim());
    setStatus("Opening analysis …");
    window.close();
  } catch (err) {
    if (err.code === "NO_GAME" || err.needsReload) {
      // The chess SPA may not have exposed the just-finished game yet, or the tab was open before
      // the installation and has no content script → reload once and retry.
      try {
        setStatus("Loading the game page …");
        await reloadActiveAndAnalyze($("username").value.trim(), err.tabId);
        setStatus("Opening analysis …");
        window.close();
        return;
      } catch (err2) { err = err2; }
    }
    setStatus(err.message, true);
    // Couldn't find the username? Expand the manual section and focus the field,
    // so the user can type it (or paste an older game).
    $("manual").open = true;
    if (err.code === "NO_USERNAME") $("username").focus();
  } finally {
    btn.disabled = false;
  }
}

async function init() {
  // Seed the saved username so the field and the analyze flow have it.
  try {
    const { username = "" } = await browserAPI.storage.local.get("username");
    if (username) $("username").value = username;
  } catch {}

  // If a background flow (keyboard shortcut / in-page button) just failed, surface that reason and
  // open the paste box instead of auto-retrying.
  try {
    const { pendingError } = await browserAPI.storage.local.get("pendingError");
    if (pendingError) {
      await browserAPI.storage.local.remove("pendingError");
      setStatus(pendingError, true);
      $("manual").open = true;
      $("manualInput").focus();
      return;
    }
  } catch {}

  let tab = null;
  try { [tab] = await browserAPI.tabs.query({ active: true, currentWindow: true }); } catch {}
  if (isSupportedChessUrl(tab && tab.url)) {
    runCurrentAnalysis(); // on a chess game page → one-click review
  } else {
    // Not a chess game page → nothing to auto-analyze; invite a paste, but leave "Manual setup"
    // collapsed by default so the popup opens clean (the user can expand it when they want it).
    setStatus("Open a chess.com or Lichess game to review it — or use Manual setup below to paste a URL, PGN, or FEN.");
  }
}

$("saveUser").addEventListener("click", async () => {
  const username = $("username").value.trim();
  await browserAPI.storage.local.set({ username });
  setStatus(username ? `Saved: ${username}` : "Username cleared.");
});

$("analyzeCurrent").addEventListener("click", runCurrentAnalysis);

$("liveMode").addEventListener("click", async () => {
  const btn = $("liveMode");
  btn.disabled = true;
  setStatus("Opening live board …");
  try {
    await browserAPI.tabs.create({
      url: browserAPI.runtime.getURL("analysis.html#live"),
    });
    window.close();
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("progressMode").addEventListener("click", async () => {
  const btn = $("progressMode");
  btn.disabled = true;
  setStatus("Opening your progress ...");
  try {
    // The Progress page is engine-free: it only reads the saved Library, so it opens instantly.
    await browserAPI.tabs.create({ url: browserAPI.runtime.getURL("progress.html") });
    window.close();
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("learnMode").addEventListener("click", async () => {
  const btn = $("learnMode");
  btn.disabled = true;
  setStatus("Opening Learn with Chess Review …");
  try {
    await browserAPI.tabs.create({ url: browserAPI.runtime.getURL("learn.html") });
    window.close();
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("analyzeManual").addEventListener("click", async () => {
  const btn = $("analyzeManual");
  const raw = $("manualInput").value.trim();
  if (!raw) return setStatus("Paste a URL or PGN.", true);
  btn.disabled = true;
  try {
    // Order matters: pasted PGN/FEN text can contain site URLs in its tags, so detect those by
    // shape BEFORE any URL handling, or a chess.com PGN gets misrouted into an archive lookup.
    if (looksLikePgn(raw)) {
      // Full PGN (or bare movetext) → analyse directly, no username/archive needed.
      await openAnalysisTab({ pgn: raw, meta: {}, source: "pgn" });
    } else if (looksLikeFen(raw)) {
      // A FEN string → analyse from that position (no move history).
      await openAnalysisTab({ pgn: fenToPgn(raw), meta: {}, source: "fen" });
    } else if (/lichess\.org/i.test(raw)) {
      // Lichess URL → fetch the PGN straight from Lichess's public API (no username needed).
      const li = parseLichessGameId(raw);
      if (!li) throw new Error("Couldn't read a game ID from that Lichess URL.");
      setStatus("Fetching game from Lichess …");
      const pgn = await fetchLichessPgn(li.id);
      await openAnalysisTab({ pgn, meta: { url: `https://lichess.org/${li.id}`, gameId: li.id, flip: parseLichessFlip(raw) }, source: "url-lichess" });
    } else if (parseGameId(raw) || /chess\.com|^https?:/i.test(raw)) {
      // chess.com URL → look it up via the API by game ID. Manual paste is an explicit "older game"
      // request, so search far back (the active-tab flow stays shallow for speed).
      const parsed = parseGameId(raw);
      const username = $("username").value.trim();
      if (!username) throw new Error("Set a username to fetch via URL.");
      if (!parsed) throw new Error("Couldn't read a game ID from the URL.");
      setStatus("Searching your archive …");
      const game = await findGameById(username, parsed.id, { monthsBack: 18 });
      if (!game || !game.pgn) throw new Error("Couldn't find this game in the last 18 months of " + username + "'s archive. Paste the PGN instead.");
      await openAnalysisTab({ pgn: game.pgn, meta: { ...gameMeta(game), flip: parseFlip(raw) }, source: "url" });
    } else {
      // Unrecognised → last-ditch, treat as PGN so a stray paste still gets a chance.
      await openAnalysisTab({ pgn: raw, meta: {}, source: "pgn" });
    }
    window.close();
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    btn.disabled = false;
  }
});


/* ---------------- Recent games by username ---------------- */

const RECENT_KEY = (site) => `recentUser:${site}`;
// The last name per site is what the field opens with; the *list* is what saves retyping every other
// player. They are per site because a Lichess handle and a Chess.com handle are different accounts.
const RECENT_LIST_KEY = (site) => `recentUsers:${site}`;
const RECENT_LIST_MAX = 8;
let recentSite = "lichess";
let recentGames = [];
let recentPager = null;   // pages through ALL of the user's games; null until a Fetch
let recentViewer = "";

function recentStatus(msg, isError = false) {
  const el = $("recentStatus");
  el.textContent = msg || "";
  el.style.color = isError ? "#f5746a" : "var(--ink-2)";
}

function setRecentSite(site) {
  recentSite = site === "chesscom" ? "chesscom" : "lichess";
  for (const btn of document.querySelectorAll("#sitePicker .site-btn")) {
    const on = btn.dataset.site === recentSite;
    btn.classList.toggle("on", on);
    // Keep the accessible state in step with the visual "on" class (screen readers get the toggle).
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  }
}

// The usernames this popup has fetched before, newest first. Typing one again is the thing this
// avoids; the field also carries the list as a <datalist>, so the browser's own suggestion dropdown
// offers them as you type.
async function savedRecentUsers(site) {
  try {
    const key = RECENT_LIST_KEY(site);
    const stored = await browserAPI.storage.local.get([key, RECENT_KEY(site)]);
    const list = Array.isArray(stored[key]) ? stored[key].filter((name) => typeof name === "string" && name.trim()) : [];
    // An install from before this list only has the one saved name. Carry it in rather than letting
    // the first fetch of a new name quietly drop it.
    const last = String(stored[RECENT_KEY(site)] || "").trim();
    if (last && !list.some((name) => name.toLowerCase() === last.toLowerCase())) list.push(last);
    return list;
  } catch {}
  return [];
}

// The names offered for the current site: the remembered list, with the site's last-used name in
// front so it leads both the datalist and the chips even on an install that predates the list.
function recentUserChoices(list, last) {
  if (!last) return [...list];
  return [last, ...list.filter((name) => name.toLowerCase() !== last.toLowerCase())];
}

function renderRecentUserChoice(names) {
  const list = $("recentUserList");
  if (list) list.replaceChildren(...names.map((name) => {
    const option = document.createElement("option");
    option.value = name;
    return option;
  }));
  const chips = $("recentSaved");
  if (!chips) return;
  const label = names.length ? [Object.assign(document.createElement("span"), { className: "lbl", textContent: "Recent:" })] : [];
  chips.replaceChildren(...label, ...names.map((name) => {
    const button = document.createElement("button");
    button.type = "button";       // inside the form's section: never submit it
    button.textContent = name;
    button.title = `Fetch ${name}'s games`;
    button.addEventListener("click", () => {
      $("recentUser").value = name;
      fetchRecentGames();
    });
    return button;
  }));
}

async function loadRecentUser(site) {
  let stored = {};
  try { stored = await browserAPI.storage.local.get([RECENT_KEY(site), "username"]); } catch {}
  // Chess.com used to be the only site that fell back to the shared handle; keep that behaviour.
  const last = stored[RECENT_KEY(site)] || (site === "chesscom" ? stored.username || "" : "");
  renderRecentUserChoice(recentUserChoices(await savedRecentUsers(site), last));
  return last;
}

// Remember a name the fetch actually succeeded with, so a typo is never offered back.
async function rememberRecentUser(site, name) {
  const clean = String(name || "").trim();
  if (!clean) return;
  const list = await savedRecentUsers(site);
  const next = recentUserChoices(list, clean).slice(0, RECENT_LIST_MAX);
  try {
    await browserAPI.storage.local.set({ [RECENT_KEY(site)]: clean, [RECENT_LIST_KEY(site)]: next });
  } catch {}
  renderRecentUserChoice(next);
}

async function initRecent() {
  try {
    const stored = await browserAPI.storage.local.get("recentSite");
    setRecentSite(stored.recentSite || "lichess");
  } catch {}
  try { $("recentUser").value = await loadRecentUser(recentSite); } catch {}
  // Username → game list is the main path when the current tab is not a game, so open it there.
  let tab = null;
  try { [tab] = await browserAPI.tabs.query({ active: true, currentWindow: true }); } catch {}
  if (!isSupportedChessUrl(tab && tab.url)) $("recent").open = true;
}

for (const btn of document.querySelectorAll("#sitePicker .site-btn")) {
  btn.addEventListener("click", async () => {
    setRecentSite(btn.dataset.site);
    resetRecentList();   // a list (and its Load more pager) belongs to one site
    try { await browserAPI.storage.local.set({ recentSite }); } catch {}
    try { $("recentUser").value = await loadRecentUser(recentSite); } catch {}
    recentStatus("");
  });
}

function resetRecentList() {
  recentPager = null; recentGames = []; recentViewer = "";
  $("recentList").replaceChildren();
  $("recentMore").hidden = true;
}

// Footer button: visible while the pager says older games remain.
function updateRecentMore() {
  const more = $("recentMore");
  more.hidden = !recentPager || recentPager.done;
  more.disabled = false;
  more.textContent = "Load more games";
}

function recentCountStatus() {
  const n = recentGames.length;
  recentStatus(recentPager && recentPager.done
    ? `All ${n} game${n === 1 ? "" : "s"} loaded. Click one to review it.`
    : `${n} game${n === 1 ? "" : "s"} loaded. Click one to review it.`);
}

async function fetchRecentGames() {
  const btn = $("fetchRecent");
  const user = $("recentUser").value.trim();
  const site = recentSite; // the site picker can change while the request is in flight
  if (!isValidUsername(user, site)) {
    recentStatus(`Type a ${site === "lichess" ? "Lichess" : "Chess.com"} username.`, true);
    return;
  }
  btn.disabled = true;
  resetRecentList();
  recentStatus(`Fetching ${user}'s games from ${site === "lichess" ? "Lichess" : "Chess.com"} …`);
  const pager = createRecentGamesPager(user, site);
  recentPager = pager; recentViewer = user;
  try {
    const { games } = await pager.loadMore();
    // Only a name that came back with games is worth offering again (a typo never is).
    await rememberRecentUser(site, user);
    if (pager !== recentPager || site !== recentSite) return; // user switched site / fetched again meanwhile
    recentGames = games.slice();
    renderRecentRows(games, user);
    recentCountStatus();
    updateRecentMore();
  } catch (err) {
    if (pager === recentPager && site === recentSite) { recentStatus(err.message, true); recentPager = null; }
  } finally {
    btn.disabled = false;
  }
}

// The field lives in a form so Enter fetches and so the browser sees a named username field it can
// autofill; the submit is ours either way.
$("recentForm").addEventListener("submit", (event) => {
  event.preventDefault();
  fetchRecentGames();
});

// "Load more games" at the bottom of the list: append the next (older) page, over and over,
// until the pager reports the account has no more games.
$("recentMore").addEventListener("click", async () => {
  const pager = recentPager, more = $("recentMore");
  if (!pager) return;
  more.disabled = true; more.textContent = "Loading …";
  try {
    const { games } = await pager.loadMore();
    if (pager !== recentPager) return;
    recentGames.push(...games);
    renderRecentRows(games, recentViewer);
    recentCountStatus();
  } catch (err) {
    if (pager === recentPager) recentStatus(err.message, true);   // the button stays, so it can be retried
  } finally {
    if (pager === recentPager) updateRecentMore();
  }
});

function renderRecentRows(entries, viewer) {
  $("recentList").append(...entries.map((entry) => {
    const { who, mine } = describeEntry(entry, viewer);
    // Older pages reach back years, so add the year once it is not the current one.
    const when = entry.playedAt ? new Date(entry.playedAt) : null;
    const date = when ? when.toLocaleDateString(undefined, when.getFullYear() === new Date().getFullYear() ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" }) : "";
    const badgeClass = mine === "Win" ? "win" : mine === "Loss" ? "loss" : mine === "Draw" ? "draw" : "";
    const row = document.createElement("button");
    row.className = "recent-row";
    row.type = "button";
    const badge = document.createElement("span");
    badge.className = `badge ${badgeClass}`;
    badge.textContent = mine || entry.result;
    const whoEl = document.createElement("span");
    whoEl.className = "who";
    whoEl.textContent = who;
    const top = document.createElement("div");
    top.className = "top";
    top.append(badge, whoEl);
    const sub = document.createElement("div");
    sub.className = "sub";
    const details = describeDetails(entry);
    sub.textContent = [date, details.meta].filter(Boolean).join(" | ");
    row.append(top, sub);
    if (details.opening) {
      const op = document.createElement("div");
      op.className = "opening";
      op.textContent = details.opening;
      op.title = details.opening;
      row.append(op);
    }
    row.addEventListener("click", () => reviewRecentGame(entry, viewer));
    return row;
  }));
}

async function reviewRecentGame(entry, viewer) {
  // Tell the analysis page which player is the user, so the board opens from their side and the
  // result/accuracy are theirs. Without it the page guesses from the stored chess.com handle only.
  recentStatus("Opening analysis …");
  try {
    if (entry.source === "lichess") {
      await openAnalysisTab({ pgn: entry.pgn, meta: { url: entry.url, gameId: entry.gameId, myName: viewer }, source: "recent-lichess" });
    } else {
      await openAnalysisTab({ pgn: entry.pgn, meta: { ...gameMeta(entry.raw), myName: viewer }, source: "recent-chesscom" });
    }
    window.close();
  } catch (err) {
    recentStatus(err.message, true);
  }
}

init();
initRecent();
initLanguage();
