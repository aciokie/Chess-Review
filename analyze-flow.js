// analyze-flow.js — shared flow used by both the popup (click) and background
// (shortcut): find the game from the active chess.com tab and open the analysis page.

import { findGameById, gameMeta, parseFlip, parseGameId } from "./chesscom.js";
import { computerGame, computerGameError } from "./lib/computer-game.js";
import { parseLichessGameId, parseLichessFlip, fetchGamePgn as fetchLichessPgn } from "./lichess.js";
import { browserAPI } from "./browser-compat.js";
import { canonicalGameId } from "./gameid.js";
import { archivePlayers } from "./lib/player-history.js";
import { cleanPerspective } from "./lib/identity.js";
import { checkImport, waitImport } from "./lib/import-request.js";
import { tcnToPgn } from "./lib/tcn.js";
import { sanMovesToPgn } from "./lib/page-moves.js";

// Dev-only diagnostics; set globalThis.CHESS_REVIEW_DEBUG = true to see game-identity resolution.
function dbg(...args) { if (globalThis.CHESS_REVIEW_DEBUG === true) console.log("[Chess Review]", ...args); }

/** Save the analysis payload and open analysis.html in a new tab. */
export async function openAnalysisTab(payload) {
  // The popup, keyboard shortcut, and in-page button can all launch a review. A timestamp
  // alone collides when two of those arrive in the same millisecond, causing one tab to read
  // the other tab's payload. UUIDs keep each storage handoff independent.
  const jobId = globalThis.crypto?.randomUUID?.()
    || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await browserAPI.storage.local.set({ [`job:${jobId}`]: payload });
  await browserAPI.tabs.create({
    url: browserAPI.runtime.getURL(`analysis.html#${jobId}`),
  });
}

async function getActiveTab() {
  const [tab] = await browserAPI.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

// True for chess.com / lichess.org pages — the only sites where the analyze flow can find a game.
export function isSupportedChessUrl(url) {
  return /^https:\/\/(www\.)?chess\.com\//.test(url || "") || /^https:\/\/(www\.)?lichess\.org\//.test(url || "");
}

// Reload the active chess tab, wait for it to finish loading, let the SPA settle, then analyze again.
// Used as a one-shot retry when the just-finished game hasn't been exposed by the page SPA yet.
export async function reloadActiveAndAnalyze(username, tabId = null) {
  const tab = tabId == null ? await getActiveTab() : await browserAPI.tabs.get(tabId);
  if (!tab || tab.id == null) throw new Error("No active tab");
  if (!isSupportedChessUrl(tab.url)) throw new Error("Not a supported chess site");
  await new Promise((resolve, reject) => {
    const finish = (err) => {
      browserAPI.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      if (err) reject(err); else resolve();
    };
    const onUpdated = (id, info) => {
      if (id === tab.id && info.status === "complete") {
        finish();
      }
    };
    const timer = setTimeout(() => {
      finish(new Error("reload timed out"));
    }, 12000);
    browserAPI.tabs.onUpdated.addListener(onUpdated);
    Promise.resolve().then(() => browserAPI.tabs.reload(tab.id)).catch(finish);
  });
  await new Promise((r) => setTimeout(r, 900)); // let the chess.com SPA hydrate the game page
  // Chess.com can finish loading before it shows the players' names, so a first read can come back
  // empty even on a healthy page: retry briefly before giving up.
  for (let attempt = 0; ; attempt++) {
    try { return await analyzeActiveTab(username, tab.id); }
    catch (error) { if (error.code !== "NO_USERNAME" || attempt >= 2) throw error; }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Ask the content script in a tab for the game ID, etc. */
async function getGameInfoFromTab(tabId) {
  try {
    return await browserAPI.tabs.sendMessage(tabId, { type: "getGameInfo" });
  } catch {
    return null; // no content script on the page (not chess.com)
  }
}

/** Fresh read of the page's own move list (SAN), in case getGameInfo's movetext is
 *  not yet populated when the button is clicked (game-over DOM state). */
async function getDomMovesFromTab(tabId) {
  try {
    const reply = await browserAPI.tabs.sendMessage(tabId, { type: "getDomMoves" });
    return (reply && reply.moveListText) || null;
  } catch {
    return null;
  }
}

/**
 * Primary flow: use the active tab's game ID, fetch the PGN from the API, and open
 * the analysis. Throws an error with a user-friendly message if something is missing.
 */
export async function analyzeActiveTab(username, tabId = null) {
  const tab = tabId == null ? await getActiveTab() : await browserAPI.tabs.get(tabId);
  if (!tab) throw new Error("Could not find the active tab.");
  try {
    const payload = await loadTabGamePayload(tab, username);
    await openAnalysisTab(payload);
  } catch (err) {
    // Keep retries attached to this game even if the user changes the active tab.
    err.tabId = tab.id;
    throw err;
  }
}

/**
 * Read-only import shared with the post-game preview. Never opens a tab, reloads the source or
 * changes review settings — it only resolves the game the tab is showing.
 */
export async function loadGameFromTab(tabId, { signal } = {}) {
  checkImport(signal);
  const tab = await waitImport(browserAPI.tabs.get(tabId), signal);
  if (!isSupportedChessUrl(tab?.url)) throw Error("Unsupported game page");
  // `remember: false`: a page the user merely visited must never overwrite the account handle that
  // seats reviews (and drives the Progress page). Only an actual review may learn it.
  return loadTabGamePayload(tab, undefined, signal, { remember: false });
}

async function loadTabGamePayload(tab, username, signal, { remember = true } = {}) {
  checkImport(signal);
  const pageInfo = await getGameInfoFromTab(tab.id);
  const info = pageInfo || {};

  // Lichess: the content script reports site:"lichess" (or we recognise the URL). Lichess gives us
  // the full PGN directly from a game id — no username/archive search needed.
  const isLichess = (info && info.site === "lichess") || /:\/\/(www\.)?lichess\.org\//i.test(tab.url || "");
  if (isLichess) return analyzeLichessTab(info, tab.url || "");

  // A finished Chess.com BOT game has no public archive entry and may never get a numeric id: its
  // PGN is rebuilt LOCALLY from the page's own main-line move list (content.js reports
  // info.computerGame). Only the current page's id is trusted — a rematch's stale tab URL, or a
  // page whose game id disagrees with the URL, is refused rather than reloaded or looked up.
  const pageUrl = (info && info.url) || tab.url;
  const pageGame = parseGameId(String(pageUrl || "").split(/[?#]/, 1)[0]);
  if (pageGame?.type === "computer" || (info && info.gameType === "computer") ||
      /^https:\/\/(?:www\.)?chess\.com\/(?:game|play)\/computer\/?(?:[?#]|$)/i.test(pageUrl || "")) {
    const id = pageGame?.id;
    if ((pageGame && pageGame.type !== "computer") || ((info && info.gameId) && info.gameId !== id)) throw computerGameError();
    const game = computerGame(info, id);
    const meta = { ...gameMeta(game), flip: parseFlip(pageUrl) ?? (info && info.flip != null ? info.flip : null) };
    if (id) meta.gameId = "computer:" + id;
    const perspective = cleanPerspective(info.perspective);
    if (perspective) meta.perspective = perspective;
    return { pgn: game.pgn, meta, source: "active-tab" };
  }

  // Game id: prefer the content script's real-time location.pathname (authoritative for SPA navigation
  // where tab.url may lag behind history.pushState), then fall back to the tab URL. The content script
  // reads location.pathname at message time, so it always reflects the current page even during SPA
  // transitions. The tab URL is kept as fallback for cases where the content script isn't injected yet.
  const fromPage = (info && info.gameId) || null;
  const fromUrl = parseGameId(tab.url)?.id || null;
  const gameId = canonicalGameId({ gameId: fromPage || fromUrl });
  if (fromPage && fromUrl && fromPage !== fromUrl) {
    // The content script and the (possibly lagging) tab URL disagree — the SPA is mid-navigation.
    // The live page wins; log it so a persistent mismatch is visible during development.
    console.warn("[Chess Review] chess.com game id mismatch (page vs tab.URL):", { page: fromPage, tabUrl: fromUrl });
  }
  if (!fromPage && !fromUrl) {
    // Surface a diagnostic when the page clearly IS a game page but no id parsed — that means the URL
    // scheme changed and GAME_ID_RE (chesscom.js + content.js) needs widening.
    if (/\/(?:game|analysis)\b/.test(tab.url || "")) {
      console.warn("[Chess Review] a chess.com game/analysis URL was open but no game id parsed — the " +
        "URL scheme may have changed; widen GAME_ID_RE in chesscom.js (and the synced copy in content.js):", tab.url);
    }
    // Tagged so the background can reload the tab once and retry (the SPA often hasn't exposed
    // the just-finished game's URL yet — a reload fixes it without the user doing it manually).
    const e = new Error("No open chess.com game page found.\nPaste a URL/PGN instead.");
    e.code = "NO_GAME";
    throw e;
  }

  // Build the list of usernames whose archive might hold this game, best → worst:
  // the player(s) read off the page first, then any provided/stored handle. A game lives in BOTH
  // players' archives, so trying each in turn means a wrong or own stored username (e.g. when you
  // open SOMEONE ELSE'S game) no longer blocks the lookup.
  const provided = (username || "").trim();
  const detected = Array.isArray(info.usernames) ? info.usernames : (info.username ? [info.username] : []);
  const candidates = [];
  const addCand = (n) => {
    n = (n || "").trim();
    if (n && !candidates.some((x) => x.toLowerCase() === n.toLowerCase())) candidates.push(n);
  };
  detected.forEach(addCand);
  addCand(provided);
  // Local game history offers extra lookup candidates (the recurring players for this platform).
  // They are lookup hints, never ownership claims, so they only fill the slots the page left open.
  try { (await archivePlayers(browserAPI.storage.local, "")).forEach(addCand); } catch {}
  // Bound the archive lookups: on a busy page the sweep may surface a few extra handles, but the
  // two players + the stored handle are always at the front, so 4 candidates is plenty.
  candidates.length = Math.min(candidates.length, 4);

  // Try each candidate's archive; the first one that actually contains the game wins. A bad handle
  // (404) or transient network error on one candidate just falls through to the next. findGameById is
  // cache-first (a previously fetched game costs no request) then fast-then-deep: the current/prev
  // month, fetched one after the other, resolves a just-finished game in ~one hop, and only an older game opened from a
  // review URL falls through to the serial page-back.
  let game = null;
  for (const user of candidates) {
    try {
      const hit = await findGameById(user, gameId);
      if (hit && hit.pgn) { game = hit; break; }
    } catch { /* invalid user / network error for this candidate → try the next */ }
  }
  dbg("archive sweep done", { gameId, found: !!game, candidates });
  if (!game || !game.pgn) {
    // A game whose archive hasn't published yet (it just finished) is still served live: Chess.com's
    // /callback/live/game/{id} returns moveList in TCN encoding plus pgnHeaders — no PGN field — so we
    // decode it via lib/tcn.js. Guest games are NOT served here (the endpoint answers 404 "Game is not
    // found." for them), which is what the page fallback below is for.
    try {
      const cb = await fetchCallbackGame(gameId);
      dbg("callback answered", { gameId, ok: !!cb, hasMoveList: !!cb?.game?.moveList });
      if (cb?.game?.moveList) {
        game = {
          pgn: tcnToPgn(cb),
          url: `https://www.chess.com/game/live/${cb.game.id}`,
          time_class: cb.game.timeClass || "",
          end_time: cb.game.endTime || null,
          white: { username: String(cb.game.pgnHeaders?.White || ""), result: "" },
          black: { username: String(cb.game.pgnHeaders?.Black || ""), result: "" },
        };
      }
    } catch (e) { dbg("callback threw", { gameId, message: e?.message }); /* fall through to the page's own move list */ }
  }
  if (!game || !game.pgn) {
    // Guest games have no public archive and the callback endpoint refuses them, so the page the user
    // is looking at is the only source left: its move list (SAN) and result. The content script reads
    // them via getGameInfo, but always re-read the DOM here too — the page may have changed since
    // getGameInfo ran, and getGameInfo's readMoveListText() may have used different selectors.
    const domMoves = await getDomMovesFromTab(tab.id);
    dbg("dom moves re-read", { gameId, domMoves: domMoves ? domMoves.slice(0, 80) : null });
    const pageInfo = domMoves ? { ...info, movetext: domMoves } : info;
    dbg("page info for page-moves fallback", { gameId, movetext: pageInfo?.movetext, result: pageInfo?.result, usernames: pageInfo?.usernames });
    const fromPage = gameFromPageMoves(pageInfo, gameId);
    dbg("page-moves fallback", { gameId, ok: !!fromPage });
    if (fromPage) game = fromPage;
  }
  if (!game || !game.pgn) {
    if (!candidates.length) {
      const e = new Error("Couldn't detect a username automatically — enter it below.");
      e.code = "NO_USERNAME"; // the popup uses this code to open the manual section
      // Chrome adds no content script to tabs opened before the installation: without one there are
      // no player names to read, and reloading the tab starts the script. Callers retry instead of
      // failing a first review.
      e.needsReload = !pageInfo;
      throw e;
    }
    const e = new Error(
      "Couldn't find this game in either player's public archive (a game that just finished can take a few seconds to appear). Try again, or paste the PGN."
    );
    // A just-finished game is not published yet; callers can tell that apart from a real failure.
    e.code = "GAME_NOT_ARCHIVED";
    throw e;
  }
  // Remember the user's OWN handle for next time — but never overwrite it with an opponent's name
  // picked up from someone else's game. Only persist an explicitly typed handle, or seed an empty
  // store with the page's POV player on first run.
  if (remember && provided) {
    await browserAPI.storage.local.set({ username: provided });
  } else if (remember) {
    const { username: stored } = await browserAPI.storage.local.get("username");
    if (!stored && detected[0] && !/^guest/i.test(detected[0])) await browserAPI.storage.local.set({ username: detected[0] });
  }

  // Board perspective: the page's own ?flip= hint is the user's actual POV, so it's the primary
  // signal. Read it straight from the tab URL (works even if the content script is stale), falling
  // back to whatever the content script reported. Null = no hint → the analysis page uses the
  // username match (defaults to White at the bottom).
  const flip = parseFlip(tab.url) ?? (info && info.flip != null ? info.flip : null);
  // Pin meta.gameId to the canonical id we resolved and looked the game up with — never let a
  // weaker derivation (e.g. a game.url that failed to parse) silently override it.
  const meta = { ...gameMeta(game), gameId, flip };
  // Signed-in account and bottom player as read from the page, for identity resolution.
  const perspective = cleanPerspective(info.perspective);
  if (perspective) meta.perspective = perspective;
  // Country flags: the API knows WHO is white/black; the page knows each player's country id. Match
  // them by username so the right flag lands on the right side (analysis.js resolves id → flag art).
  attachCountries(meta, info && info.countries);
  dbg("detected game", { gameId, site: "chesscom", players: [meta.white?.user, meta.black?.user] });
  checkImport(signal);
  return { pgn: game.pgn, meta, source: "active-tab" };
}

// Fetch a single game from Chess.com's own /callback/live/game/{id} JSON endpoint. Works for any
// game, including guest accounts that have no public archive. Returns the parsed JSON or null.
async function fetchCallbackGame(gameId) {
  const res = await fetch(`https://www.chess.com/callback/live/game/${gameId}`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) return null;
  return res.json();
}

/**
 * Build an API-shaped game record from the moves and result the page itself shows.
 *
 * This is the only source for a guest game: the players have no public archive, and
 * /callback/live/game/{id} answers 404 {"message":"Game is not found."} for them (verified against a
 * real guest game — the page's own request 404s too, because the game arrived over Chess.com's live
 * socket and was never archived). The page does render the game, so the content script reads its move
 * list and result and lib/page-moves.js rebuilds the PGN. Returns null when nothing readable is there.
 */
function gameFromPageMoves(info, gameId) {
  const movetext = (info?.movetext || "").trim();
  if (!movetext) return null;
  // detectUsernames() is ordered bottom → top, and flip=true means Black sits at the bottom.
  const names = (Array.isArray(info?.usernames) ? info.usernames : []).filter(Boolean);
  const bottom = names[0] || "";
  const top = names[1] || "";
  const flip = info?.flip === true;
  const white = (flip ? top : bottom) || "White";
  const black = (flip ? bottom : top) || "Black";
  const result = /^(1-0|0-1|1\/2-1\/2)$/.test(info?.result || "") ? info.result : "*";
  const sideResult = (colour) => {
    if (result === "*") return "";
    if (result === "1/2-1/2") return "draw";
    return (colour === "w" ? "1-0" : "0-1") === result ? "win" : "loss";
  };
  try {
    const pgn = sanMovesToPgn(movetext.split(/\s+/), {
      White: white,
      Black: black,
      Result: result,
      Site: "Chess.com",
      Event: "Live Chess",
    });
    return {
      pgn,
      url: `https://www.chess.com/game/${gameId}`,
      time_class: "",
      end_time: null,
      white: { username: white, result: sideResult("w") },
      black: { username: black, result: sideResult("b") },
    };
  } catch (err) {
    // A half-rendered or variation-spliced move list must fail loudly here, not become a review of
    // the wrong game — the caller then reports the archive miss instead.
    dbg("the page's move list could not be read", err?.message);
    return null;
  }
}

// Stamp the scraped { usernameLower: countryId } map onto meta.white/black by matching usernames.
// A player not present in the map (no flag on the page) just keeps countryId undefined → the
// analysis page renders the username-initial avatar for them, exactly as before.
function attachCountries(meta, countries) {
  if (!countries) return;
  const idFor = (user) => {
    const k = (user || "").toLowerCase();
    return (k && countries[k]) || null;
  };
  if (meta.white) meta.white.countryId = idFor(meta.white.user);
  if (meta.black) meta.black.countryId = idFor(meta.black.user);
}

/**
 * Lichess flow: the game id is in the page URL itself (lichess.org/<id>…), so we read it straight
 * from the tab URL and fetch the PGN from Lichess's public export API. This means a single icon
 * click works even when the content script hasn't injected yet (e.g. a tab opened before the
 * extension was reloaded) — no page reload needed. The content script, when present, only adds the
 * board orientation and a DOM move-list fallback. The PGN's own tags carry players/result.
 */
async function analyzeLichessTab(info, tabUrl) {
  const fromUrl = parseLichessGameId(tabUrl);
  const rawId = (info && info.gameId) || (fromUrl && fromUrl.id) || null;
  if (!rawId) {
    // No game id in the URL or on the page → let the popup take over (paste a URL/PGN).
    const e = new Error("No Lichess game found here. Open a game page, or paste its URL/PGN.");
    e.code = "NO_GAME";
    throw e;
  }
  const gameId = canonicalGameId({ gameId: rawId });
  let pgn = null;
  try {
    pgn = await fetchLichessPgn(gameId);
  } catch (err) {
    // API unreachable → use the full replay PGN or the moves scraped from the page, if any.
    const fallback = (info?.pgn || info?.movetext || "").trim();
    if (fallback) pgn = fallback;
    else throw new Error("Couldn't fetch this game from Lichess (try again in a moment, or paste the PGN).");
  }
  // Perspective for Lichess: the stored handle is usually the chess.com one, so it won't match the
  // Lichess players — which is exactly why opening a game you played as Black used to seat the
  // opponent at the bottom. Take the board orientation the content script read (chessground's
  // orientation-black/-white), falling back to a /black|/white segment in the URL.
  const flip = (info && info.flip != null) ? info.flip : parseLichessFlip(tabUrl);
  const meta = { url: `https://lichess.org/${gameId}`, gameId, flip };
  const perspective = cleanPerspective(info?.perspective);
  if (perspective) meta.perspective = perspective;
  dbg("detected game", { gameId, site: "lichess" });
  return { pgn, meta, source: "active-tab-lichess" };
}
