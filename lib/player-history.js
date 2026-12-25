// Local, per-site evidence. A viewed game is evidence about recurring players,
// never proof of account ownership. Keep ambiguous histories anonymous.
// Port of upstream e7417569 (lib/player-history.js). The fork keeps its popup
// username controls, so this module only *adds* an inferred account as a
// fallback: an explicit page identity or typed handle always wins.
import {flagCodeForCountryId, countryNameForId} from "../flags.js";

export const PLAYER_HISTORY_KEY = "playerHistory:v1";
const RECENT_LIMIT = 50;

function headers(pgn) {
  return Object.fromEntries([...String(pgn || "").matchAll(/^\[(\w+)\s+"([^"\r\n]*)"\]\s*$/gm)].map(m => [m[1], m[2]]));
}
function account(name) {
  const value = String(name || "").trim();
  return /^[\w-]{2,30}$/.test(value) && !/^(white|black|anonymous|guest|computer|stockfish)$/i.test(value) ? value : "";
}
function siteUrl(value) {
  if (/^(?:www\.)?chess\.com$/i.test(value || "")) return {site: "chesscom", path: ""};
  try {
    const url = new URL(value);
    if (/^(?:www\.)?chess\.com$/i.test(url.hostname)) return {site: "chesscom", path: url.pathname};
    if (/^(?:www\.)?lichess\.org$/i.test(url.hostname)) return {site: "lichess", path: url.pathname};
  } catch {}
  return null;
}
export function historyGame({pgn, meta = {}, url} = {}) {
  if (meta.imported === true) return null;
  const h = headers(pgn);
  const location = [meta.url, url, h.Link, h.Site].map(siteUrl).find(Boolean);
  if (!location) return null;
  const white = account(h.White || meta.white?.user), black = account(h.Black || meta.black?.user);
  if (!white || !black || white.toLowerCase() === black.toLowerCase()) return null;
  const id = meta.gameId || (location.site === "chesscom"
    ? location.path.match(/\/game\/(?:[a-z-]+\/)?(\d+)/i)?.[1]
    : location.path.match(/^\/([a-z0-9]{8})(?:[a-z0-9]{4})?(?:\/|$)/i)?.[1]);
  // A bot game is evidence about nothing: never learn an account or an archive candidate from one.
  const computer = location.site === "chesscom" && (/\/game\/computer\//i.test(location.path) || h.Event === "Play vs Computer");
  // Upstream's player profile shows the inferred player's flag, so a game remembers the country
  // its page reported — but only when the token maps to real flag art AND the named player on that
  // side matches, so a scraped token can never be attached to the wrong seat.
  const countries = {};
  if (location.site === "chesscom") {
    for (const [side, name] of [["white", white], ["black", black]]) {
      const player = meta[side], token = player?.countryId;
      if (account(player?.user).toLowerCase() === name.toLowerCase()
        && typeof token === "string" && flagCodeForCountryId(token) && countryNameForId(token)) {
        countries[side + "Country"] = token.trim().toUpperCase();
      }
    }
  }
  return {site: location.site, id: String(id || pgn).trim(), white, black, ...countries, ...(computer ? {computer: true} : {})};
}
function evidence(store, site, current) {
  const recent = Array.isArray(store[PLAYER_HISTORY_KEY]?.[site]) ? store[PLAYER_HISTORY_KEY][site] : [];
  const library = Array.isArray(store.library) ? store.library : [];
  const seen = new Set();
  return [current, ...recent, ...library.map(historyGame)].filter(game => {
    if (!game || game.computer || game.site !== site || !game.id || !account(game.white) || !account(game.black)
      || game.white.toLowerCase() === game.black.toLowerCase() || seen.has(game.id)) return false;
    seen.add(game.id); return true;
  });
}
export function rankPlayers(store, site, current) {
  const players = new Map();
  for (const game of evidence(store, site, current)) {
    for (const [name, opponent] of [[game.white, game.black], [game.black, game.white]]) {
      const key = name.toLowerCase();
      if (!players.has(key)) players.set(key, {name, games: 0, opponents: new Set()});
      const player = players.get(key); player.games++; player.opponents.add(opponent.toLowerCase());
    }
  }
  return [...players.values()].sort((a, b) => b.games - a.games || b.opponents.size - a.opponents.size);
}
export function inferredPlayer(store, site, current) {
  const [first, second] = rankPlayers(store, site, current);
  // Repeated matches with one friend give both players the same vote. Require
  // several opponents AND a clear frequency lead, rather than breaking that tie.
  return first && first.opponents.size >= 3 && first.games >= (second?.games || 0) + 2 ? first.name : "";
}
// The inferred player plus the country their own games reported, for the profile's flag. The
// country is only ever read from a game where the named player on that side matches the token, so
// an ambiguous history stays anonymous and a missing/unknown token stays `country: null`.
export function inferredPlayerProfile(store, site = "chesscom") {
  const name = inferredPlayer(store, site);
  if (!name) return null;
  for (const game of evidence(store, site)) {
    for (const side of ["white", "black"]) {
      const country = game[side + "Country"];
      if (game[side].toLowerCase() === name.toLowerCase()
        && typeof country === "string" && flagCodeForCountryId(country) && countryNameForId(country)) {
        return {name, country};
      }
    }
  }
  return {name, country: null};
}
export async function archivePlayers(storage, provided = "") {
  const store = await storage.get([PLAYER_HISTORY_KEY, "library", "username"]);
  // These are lookup candidates, not ownership claims. A legacy username can
  // still locate an old game's public archive without becoming the user's identity.
  return [...new Set([provided, ...rankPlayers(store, "chesscom").map(p => p.name), store.username]
    .map(account).filter(Boolean).map(name => name.toLowerCase()))].slice(0, 4);
}

let writeQueue = Promise.resolve();
export async function rememberAnalyzedGame(payload, storage) {
  const current = historyGame(payload);
  // Keep the players for orientation, but never learn an account or archive from a recurring bot.
  if (!current || current.computer) return "";
  const commit = async () => {
    const store = await storage.get([PLAYER_HISTORY_KEY, "library"]);
    const previous = store[PLAYER_HISTORY_KEY] || {};
    const recent = Array.isArray(previous[current.site]) ? previous[current.site] : [];
    const history = {...previous, [current.site]: [current, ...recent.filter(g => g?.id !== current.id)].slice(0, RECENT_LIMIT)};
    const name = inferredPlayer({...store, [PLAYER_HISTORY_KEY]: history}, current.site);
    try { await storage.set({[PLAYER_HISTORY_KEY]: history}); } catch { /* history is optional */ }
    return name;
  };
  try {
    if (globalThis.navigator?.locks?.request) return await navigator.locks.request("chess-review-player-history", commit);
    const pending = writeQueue.catch(() => {}).then(commit); writeQueue = pending;
    return await pending;
  } catch { return ""; }
}
