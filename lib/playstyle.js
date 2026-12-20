// Playstyle stats: aggregates across the user's saved library.
// All inputs are read-only from S.library records; nothing here affects scoring,
// classification, or the calibrated models.
import { GAME_PHASES } from "./game-statistics.js";

const OPENING_FALLBACK = "Unknown opening";

// A record number may arrive as a string (hand-edited backup JSON, an older save): coerce it so
// the game is never silently dropped from the accuracy/rating stats. Anything non-numeric (or
// null/empty) stays null. Same discipline as library-store's myAccSort coercion.
const num = value => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
};

// Normalize a library record's fields into playstyle-friendly values.
function norm(rec) {
  return {
    id: rec.id,
    savedAt: Number(rec.savedAt) || 0,
    myAcc: num(rec.myAcc),
    opAcc: num(rec.opAcc),
    myRating: num(rec.myRating),
    opRating: num(rec.opRating),
    result: String(rec.result || "").toLowerCase(),
    type: String(rec.type || "Unknown"),
    opening: String(rec.opening || OPENING_FALLBACK),
    eco: String(rec.eco || ""),
    date: String(rec.date || ""),
    plies: Number.isFinite(rec.plies) ? rec.plies : 0,
    fav: !!rec.fav,
    solved: !!rec.solved,
    hasBrilliant: !!rec.hasBrilliant,
    ownerStatus: String(rec.ownerStatus || "unknown"),
    // The seat the review was saved for ("w" | "b"); saveToLibrary always records it.
    meSide: rec.meSide === "b" ? "b" : "w",
    myName: String(rec.myName || "White"),
    opName: String(rec.opName || "Black"),
  };
}

// Count a game as a win/draw/loss for "me" (the tracked account side).
function myResult(rec) {
  // saveToLibrary stores `result` already from the saved seat's point of view (analysis.js
  // myResult(): "win" | "loss" | "draw" for the account being tracked), so it is used as is.
  // Flipping it by seat or name would report every win as a loss.
  const r = rec.result;
  return r === "win" || r === "loss" || r === "draw" ? r : "unknown";
}

export function computePlaystyleStats(library) {
  const games = (library || []).map(norm);
  const total = games.length;
  if (!total) return {total: 0, empty: true};

  let wins = 0, draws = 0, losses = 0;
  let whiteGames = 0, whiteWins = 0, whiteDraws = 0, whiteLosses = 0;
  let blackGames = 0, blackWins = 0, blackDraws = 0, blackLosses = 0;
  let accSum = 0, accN = 0;
  let eloSum = 0, eloN = 0;
  const openings = new Map();
  const timeControls = new Map();
  const opponents = new Map();
  let bestAcc = {game: null, acc: null};
  let worstAcc = {game: null, acc: null};
  let bestElo = {game: null, elo: null};
  let worstElo = {game: null, elo: null};
  const monthly = new Map();

  for (const g of games) {
    const mr = myResult(g);
    if (mr === "win") wins++; else if (mr === "draw") draws++; else if (mr === "loss") losses++;

    // The colour is the saved seat, not the player's name: a real account is never literally "White".
    // A game with no usable result counts toward its colour but not toward a win/draw/loss.
    const isWhite = g.meSide === "w";
    if (isWhite) { whiteGames++; if (mr === "win") whiteWins++; else if (mr === "draw") whiteDraws++; else if (mr === "loss") whiteLosses++; }
    else { blackGames++; if (mr === "win") blackWins++; else if (mr === "draw") blackDraws++; else if (mr === "loss") blackLosses++; }

    if (g.myAcc != null) {
      accSum += g.myAcc; accN++;
      if (bestAcc.acc == null || g.myAcc > bestAcc.acc) bestAcc = {game: g, acc: g.myAcc};
      if (worstAcc.acc == null || g.myAcc < worstAcc.acc) worstAcc = {game: g, acc: g.myAcc};
    }
    if (g.myRating != null) {
      eloSum += g.myRating; eloN++;
      if (bestElo.elo == null || g.myRating > bestElo.elo) bestElo = {game: g, elo: g.myRating};
      if (worstElo.elo == null || g.myRating < worstElo.elo) worstElo = {game: g, elo: g.myRating};
    }

    openings.set(g.opening, (openings.get(g.opening) || 0) + 1);
    timeControls.set(g.type, (timeControls.get(g.type) || 0) + 1);
    opponents.set(g.opName, (opponents.get(g.opName) || 0) + 1);

    if (g.date) {
      const m = g.date.slice(0, 7); // YYYY-MM
      monthly.set(m, (monthly.get(m) || 0) + 1);
    }
  }

  const topOpening = [...openings.entries()].sort((a, b) => b[1] - a[1])[0];
  const topTimeControl = [...timeControls.entries()].sort((a, b) => b[1] - a[1])[0];
  const topOpponent = [...opponents.entries()].sort((a, b) => b[1] - a[1])[0];
  const topMonth = [...monthly.entries()].sort((a, b) => b[1] - a[1])[0];

  const winRate = total ? Math.round(100 * wins / total) : null;
  const whiteWinRate = whiteGames ? Math.round(100 * whiteWins / whiteGames) : null;
  const blackWinRate = blackGames ? Math.round(100 * blackWins / blackGames) : null;
  const drawRate = total ? Math.round(100 * draws / total) : null;
  const lossRate = total ? Math.round(100 * losses / total) : null;
  const avgAcc = accN ? Math.round(accSum / accN) : null;
  const avgElo = eloN ? Math.round(eloSum / eloN) : null;

  return {
    total, empty: false,
    wins, draws, losses, winRate, drawRate, lossRate,
    whiteGames, whiteWins, whiteDraws, whiteLosses, whiteWinRate,
    blackGames, blackWins, blackDraws, blackLosses, blackWinRate,
    avgAcc, avgElo,
    topOpening: topOpening ? {name: topOpening[0], count: topOpening[1]} : null,
    topTimeControl: topTimeControl ? {name: topTimeControl[0], count: topTimeControl[1]} : null,
    topOpponent: topOpponent ? {name: topOpponent[0], count: topOpponent[1]} : null,
    topMonth: topMonth ? {name: topMonth[0], count: topMonth[1]} : null,
    bestAcc, worstAcc, bestElo, worstElo,
    monthly: monthly.size ? [...monthly.entries()].sort() : [],
  };
}

// The label of the largest count in `counts` (earlier keys win a tie), or "—" when every count is 0.
export function topCountLabel(counts, labels) {
  let best = null;
  for (const key of Object.keys(labels)) {
    const n = counts?.[key] || 0;
    if (n > 0 && (best == null || n > counts[best])) best = key;
  }
  return best == null ? "—" : labels[best];
}

export function playstylePercent(n) {
  return n == null ? "—" : n + "%";
}

export function playstyleAcc(n) {
  return n == null ? "—" : n.toFixed(1) + "%";
}

export function playstyleElo(n) {
  return n == null ? "—" : "≈ " + n;
}

// Aggregate blunder patterns across the library. Each record may carry myBlunders (computed at
// save time in analysis.js); records without it are skipped.
export function computeBlunderProfile(library) {
  const games = (library || []).filter((r) => r.myBlunders && r.myBlunders.count > 0);
  const totalGames = games.length;
  if (!totalGames) return {totalGames: 0, empty: true};

  let totalBlunders = 0;
  const byPhase = {opening: 0, middlegame: 0, endgame: 0};
  const bySituation = {ahead: 0, behind: 0, equal: 0};
  const byMotif = {};
  const byPlyRange = {early: 0, mid: 0, late: 0};

  for (const g of games) {
    const bp = g.myBlunders;
    totalBlunders += bp.count || 0;
    for (const p of GAME_PHASES) byPhase[p] = (byPhase[p] ?? 0) + (bp.byPhase?.[p] || 0);
    bySituation.ahead += (bp.bySituation?.ahead || 0);
    bySituation.behind += (bp.bySituation?.behind || 0);
    bySituation.equal += (bp.bySituation?.equal || 0);
    for (const [m, n] of Object.entries(bp.byMotif || {})) byMotif[m] = (byMotif[m] || 0) + n;
    for (const ply of bp.plies || []) {
      if (ply <= 20) byPlyRange.early++;
      else if (ply <= 40) byPlyRange.mid++;
      else byPlyRange.late++;
    }
  }

  const topMotif = Object.entries(byMotif).sort((a, b) => b[1] - a[1])[0];

  return {
    totalGames, totalBlunders,
    blundersPerGame: totalGames ? Math.round((totalBlunders / totalGames) * 10) / 10 : null,
    byPhase,
    bySituation,
    topMotif: topMotif ? {type: topMotif[0], count: topMotif[1]} : null,
    byPlyRange,
  };
}
