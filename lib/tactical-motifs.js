// Tactical motif detection — display-only, never scoring evidence.
//
// Detects tactical patterns that exist in a position (pins, skewers, hanging
// pieces, double attacks) and patterns a played move creates (forks, discovered
// attacks, sacrifices). Results are stored per-ply alongside classifications so
// the engine panel can show what tactical ideas were on the board.
//
// Pure functions: take a Chess instance, return motif descriptors. No DOM, no
// engine, no storage — Node-testable.
//
// API contract (verified against lib/chess.js in this fork):
//   chess.fen()                     -> string (used to clone; there is NO clone())
//   chess.get(square)               -> {type,color} | null   (square = "e4")
//   chess.board()                   -> rows of {square,type,color}|null, rank 8 first
//   chess.isAttacked(square, color) -> boolean
//   chess.attackers(square, color)  -> array of SQUARE NAMES (e.g. ["d4","e5"])
//   chess.moves({square, verbose})  -> array of moves with .captured
//   chess.move({from,to})           -> move | null, MUTATES the instance
//
// Never use chess._kings (0x88 internal index) or chess.clone() — neither is a
// public, stable surface here.

import { Chess } from "./chess.js";

const PIECE_VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000 };

export const MOTIF_TYPES = Object.freeze([
  "fork", "pin", "skewer", "discovered-attack",
  "hanging-piece", "double-attack", "sacrifice",
]);

const enemyOf = (color) => (color === "w" ? "b" : "w");
const fileOf = (sq) => sq.charCodeAt(0) - 97;
const rankOf = (sq) => parseInt(sq[1], 10) - 1;
const nameOf = (f, r) => String.fromCharCode(97 + f) + (r + 1);
const onBoard = (f, r) => f >= 0 && f < 8 && r >= 0 && r < 8;
const valueOf = (type) => PIECE_VALUE[type] || 0;

const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const dirsFor = (type) => {
  if (type === "r") return ROOK_DIRS;
  if (type === "b") return BISHOP_DIRS;
  if (type === "q") return [...ROOK_DIRS, ...BISHOP_DIRS];
  return [];
};

function cloneChess(chess) {
  return new Chess(chess.fen());
}

function piecesOf(chess, color) {
  const out = [];
  for (const row of chess.board()) {
    for (const sq of row) {
      if (sq && sq.color === color) out.push(sq);
    }
  }
  return out;
}

function kingOf(chess, color) {
  return piecesOf(chess, color).find((p) => p.type === "k")?.square || null;
}

function attackersOf(chess, square, color) {
  const att = chess.attackers(square, color);
  return Array.isArray(att) ? att : [];
}

// Walk outward from a square in one direction; return the occupied squares met,
// in order, as {square, type, color}. Stops after `limit` pieces.
function rayPieces(chess, square, [df, dr], limit = 2) {
  const found = [];
  let f = fileOf(square) + df;
  let r = rankOf(square) + dr;
  while (onBoard(f, r) && found.length < limit) {
    const name = nameOf(f, r);
    const piece = chess.get(name);
    if (piece) found.push({ square: name, type: piece.type, color: piece.color });
    f += df;
    r += dr;
  }
  return found;
}

// Play the move on a copy. A promotion needs its piece; without one the move is refused.
function playOn(chess, from, to, promotion) {
  const after = cloneChess(chess);
  return after.move({ from, to, promotion }) ? after : null;
}

// ---------- Move-specific detectors ----------

// Fork: the moved piece now attacks 2+ enemy pieces, at least one worth a knight.
function detectFork(chess, from, to, color, promotion) {
  const after = playOn(chess, from, to, promotion);
  if (!after) return null;
  if (!after.get(to)) return null;

  const enemy = enemyOf(color);
  const targets = [];
  for (const p of piecesOf(after, enemy)) {
    if (attackersOf(after, p.square, color).includes(to)) {
      targets.push({ type: p.type, square: p.square });
    }
  }
  if (targets.length < 2) return null;
  if (!targets.some((t) => t.type === "k" || valueOf(t.type) >= valueOf("n"))) return null;

  return {
    type: "fork",
    piece: after.get(to).type,
    square: to,
    targets,
    description: `${after.get(to).type} fork on ${targets.map((t) => t.square).join(", ")}`,
  };
}

// Discovered attack: moving our piece uncovers another of our pieces' attack on
// an enemy piece (the attacker is NOT the piece that moved).
function detectDiscoveredAttack(chess, from, to, color, promotion) {
  const after = playOn(chess, from, to, promotion);
  if (!after) return null;
  // Castling moves the rook too: what it attacks from its new square was not uncovered.
  const castled = chess.get(from)?.type === "k" && Math.abs(fileOf(to) - fileOf(from)) === 2;
  const rookTo = castled ? nameOf((fileOf(from) + fileOf(to)) / 2, rankOf(from)) : null;

  const enemy = enemyOf(color);
  const revealed = [];
  for (const p of piecesOf(after, enemy)) {
    const now = attackersOf(after, p.square, color);
    const before = attackersOf(chess, p.square, color);
    const uncovering = now.filter((a) => a !== to && a !== rookTo && !before.includes(a));
    if (uncovering.length) {
      const by = after.get(uncovering[0]);
      revealed.push({ target: { type: p.type, square: p.square }, attacker: { type: by?.type, square: uncovering[0] } });
    }
  }
  if (!revealed.length) return null;

  return {
    type: "discovered-attack",
    piece: chess.get(from)?.type,
    square: from,
    revealed,
    description: `Moving ${chess.get(from)?.type} uncovers an attack on ${revealed[0].target.square}`,
  };
}

// Sacrifice: the move gives up material — the moved piece lands where a cheaper
// enemy piece can capture it, without taking equal or greater value back.
function detectSacrifice(chess, from, to, color, promotion) {
  const moved = chess.get(from);
  if (!moved) return null;
  const captured = chess.get(to);
  if (captured && valueOf(captured.type) >= valueOf(moved.type)) return null;

  const after = playOn(chess, from, to, promotion);
  if (!after) return null;

  // Only a capture the opponent may legally play gives the piece up: a king cannot take a
  // defended piece, and a pinned piece cannot leave its line.
  const cheapest = after.moves({ verbose: true })
    .filter((m) => m.to === to && m.captured)
    .map((m) => ({ type: m.piece }))
    .sort((a, b) => valueOf(a.type) - valueOf(b.type))[0];
  // A king recapture is always "free" in material terms, so it counts too.
  if (!cheapest || (cheapest.type !== "k" && valueOf(cheapest.type) >= valueOf(moved.type))) return null;

  return {
    type: "sacrifice",
    piece: moved.type,
    square: to,
    giveUp: moved.type,
    gain: captured ? captured.type : "initiative",
    description: `${moved.type} sacrifice on ${to}`,
  };
}

// ---------- Position-based detectors ----------

// Pin: along one ray from one of our sliders, the first enemy piece is followed
// by the enemy king (absolute pin) or a more valuable enemy piece (relative pin).
function detectPin(chess, color) {
  const enemy = enemyOf(color);
  const kingSq = kingOf(chess, enemy);

  for (const slider of piecesOf(chess, color)) {
    const dirs = dirsFor(slider.type);
    if (!dirs.length) continue;
    for (const dir of dirs) {
      const [first, behind] = rayPieces(chess, slider.square, dir, 2);
      if (!first || !behind || first.color !== enemy || behind.color !== enemy) continue;
      const absolute = behind.type === "k" && behind.square === kingSq;
      const relative = behind.type !== "k" && valueOf(behind.type) > valueOf(first.type);
      if (!absolute && !relative) continue;
      return {
        type: "pin",
        piece: first.type,
        square: first.square,
        pinnedBy: slider.type,
        absolute,
        description: `${slider.type} pins ${first.type} on ${first.square} to ${absolute ? "the king" : behind.type}`,
      };
    }
  }
  return null;
}

// Skewer: the first enemy piece on a ray is more valuable than the slider, and a
// less valuable enemy piece sits behind it on the same line.
function detectSkewer(chess, color) {
  const enemy = enemyOf(color);

  for (const slider of piecesOf(chess, color)) {
    const dirs = dirsFor(slider.type);
    if (!dirs.length) continue;
    for (const dir of dirs) {
      const [first, behind] = rayPieces(chess, slider.square, dir, 2);
      if (!first || !behind || first.color !== enemy || behind.color !== enemy) continue;
      if (valueOf(first.type) <= valueOf(slider.type)) continue;
      if (valueOf(behind.type) >= valueOf(first.type)) continue;
      return {
        type: "skewer",
        piece: slider.type,
        square: slider.square,
        target: { type: first.type, square: first.square },
        behind: { type: behind.type, square: behind.square },
        description: `${slider.type} skewers ${first.type} and ${behind.type}`,
      };
    }
  }
  return null;
}

// Hanging piece: one of our pieces worth a knight or more is attacked by a
// cheaper enemy piece and is not defended enough to survive the trade.
function detectHangingPiece(chess, color) {
  const enemy = enemyOf(color);
  let worst = null;

  for (const p of piecesOf(chess, color)) {
    if (p.type === "k" || p.type === "p") continue;
    if (valueOf(p.type) < valueOf("n")) continue;
    const attackers = attackersOf(chess, p.square, enemy);
    if (!attackers.length) continue;
    const defenders = attackersOf(chess, p.square, color);
    const cheapest = attackers
      .map((sq) => chess.get(sq))
      .filter(Boolean)
      .sort((a, b) => valueOf(a.type) - valueOf(b.type))[0];
    if (!cheapest || valueOf(cheapest.type) >= valueOf(p.type)) continue;
    if (defenders.length >= attackers.length) continue;
    if (!worst || valueOf(p.type) > valueOf(worst.type)) {
      worst = { type: p.type, square: p.square, attackers: attackers.length, defenders: defenders.length };
    }
  }
  if (!worst) return null;
  return {
    type: "hanging-piece",
    piece: worst.type,
    square: worst.square,
    attackers: worst.attackers,
    defenders: worst.defenders,
    description: `${worst.type} on ${worst.square} is hanging`,
  };
}

// Double attack: two of our pieces can capture the same enemy piece.
function detectDoubleAttack(chess, color) {
  const threats = new Map();
  for (const p of piecesOf(chess, color)) {
    for (const m of chess.moves({ square: p.square, verbose: true })) {
      if (!m.captured) continue;
      if (!threats.has(m.to)) threats.set(m.to, []);
      threats.get(m.to).push({ type: p.type, square: p.square });
    }
  }
  for (const [square, attackers] of threats) {
    if (attackers.length >= 2) {
      const target = chess.get(square);
      return {
        type: "double-attack",
        target: { type: target?.type || "piece", square },
        attackers,
        description: `Double attack on ${target?.type || "piece"} at ${square}`,
      };
    }
  }
  return null;
}

// ---------- Public API ----------

/**
 * Detect every tactical motif for a played move.
 *
 * @param {Chess} chess  Position BEFORE the move.
 * @param {string|null} from  Origin square ("e4") or null for position-only motifs.
 * @param {string|null} to    Destination square ("e5") or null.
 * @param {"w"|"b"} color     Side that made the move.
 * @param {string} [promotion] Promotion piece of the move, if it promotes.
 * @returns {Array<object>}   Motif descriptors (never throws).
 */
export function detectMotifs(chess, from, to, color, promotion) {
  const motifs = [];
  const run = (fn) => {
    try {
      const found = fn();
      if (found) motifs.push(found);
    } catch {
      // A detector must never break a review — skip it and keep the others.
    }
  };

  // The resulting position: position-only motifs must describe the board the
  // move produced, not the one it came from (positions[i-1] vs positions[i]).
  let after = chess;
  let moved = false;
  if (from && to) {
    try {
      const next = playOn(chess, from, to, promotion);
      if (next) { after = next; moved = true; }
    } catch {
      // Illegal/stale move: fall back to position-only detection.
    }
  }

  // Motifs the move itself created.
  if (moved) {
    run(() => detectFork(chess, from, to, color, promotion));
    run(() => detectDiscoveredAttack(chess, from, to, color, promotion));
    run(() => detectSacrifice(chess, from, to, color, promotion));
  }

  // Patterns present on the resulting board. Pins and skewers matter for both
  // sides; hanging pieces and double attacks matter to the side that must act.
  run(() => detectPin(after, color));
  run(() => detectPin(after, enemyOf(color)));
  run(() => detectSkewer(after, color));
  run(() => detectSkewer(after, enemyOf(color)));

  const sideToMove = moved ? enemyOf(color) : color;
  run(() => detectHangingPiece(after, sideToMove));
  run(() => detectDoubleAttack(after, sideToMove));

  return motifs;
}
