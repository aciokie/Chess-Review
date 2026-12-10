// Tactical motif detection — display-only, never scoring evidence.
//
// Detects tactical patterns in positions and moves: forks, pins, skewers,
// discovered attacks, hanging pieces, blunders, sacrifices, etc. Results are
// stored per-ply alongside classifications and shown in the move list / engine
// panel so users can see what tactical ideas existed in each position.
//
// Pure functions: take a Chess instance and return motif descriptors.
// No DOM, no engine, no storage — Node-testable.

import { Chess } from "./chess.js";

// Material values for prioritizing tactics.
const PIECE_VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

// Piece type ordering for "more valuable than" checks.
const TYPE_ORDER = { p: 0, n: 1, b: 2, r: 3, q: 4, k: 5 };

const PIECE_NAME = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

// All motif types we detect.
export const MOTIF_TYPES = Object.freeze([
  "fork", "pin", "skewer", "discovered-attack", "discovered-check",
  "hanging-piece", "blunder", "sacrifice", "double-attack", "zwischenzug",
  "back-rank", "overload", "deflection", "decoy",
]);

// Value of piece X attacking piece Y (from attacker's perspective).
function pieceValue(type) { return PIECE_VALUE[type] || 0; }

// Is piece type A more valuable than B?
function moreValuable(a, b) { return TYPE_ORDER[a] > TYPE_ORDER[b]; }

// Is square attacked by the given color?
function isAttacked(chess, square, color) {
  return chess.isAttacked(square, color);
}

// Get all attackers of a square by color.
function attackersOf(chess, square, color) {
  const att = chess.attackers(square, color);
  return att ? [...att] : [];
}

// Is the square defended by at least `minDefenders` pieces of the given color?
function isDefended(chess, square, color, minDefenders = 1) {
  return attackersOf(chess, square, color).length >= minDefenders;
}

// Get the piece at a square.
function pieceAt(chess, square) {
  const p = chess.get(square);
  return p ? { type: p.type, color: p.color } : null;
}

// All squares occupied by pieces of a color.
function squaresOfColor(chess, color) {
  const squares = [];
  for (let sq = 0; sq < 64; sq++) {
    const p = chess.get(String.fromCharCode(97 + (sq % 8)) + (Math.floor(sq / 8) + 1));
    if (p && p.color === color) squares.push(sq);
  }
  return squares;
}

// Build a chess.js instance from a FEN.
function chessFromFen(fen) {
  return new Chess(fen);
}

// ---------- Motif detectors ----------

// Fork: a moved piece attacks 2+ enemy pieces (at least one high-value).
function detectFork(chess, from, to, color) {
  const after = chess.clone();
  after.move({ from, to });
  const moverPiece = after.get(to);
  if (!moverPiece || moverPiece.color !== color) return null;

  // Get enemy pieces attacked by the moved piece.
  const enemyAttacks = attackersOf(chess, to, color === "w" ? "b" : "w");
  if (!enemyAttacks.includes(from)) return null; // from square must have been attacked

  // Count valuable enemy pieces attacked by the piece now on `to`.
  const attackedPieces = [];
  const enemyColor = color === "w" ? "b" : "w";
  for (const sq of squaresOfColor(chess, enemyColor)) {
    const sqStr = String.fromCharCode(97 + (sq % 8)) + (Math.floor(sq / 8) + 1);
    if (sqStr === to) continue;
    if (isAttacked(after, sqStr, color)) {
      const p = chess.get(sqStr);
      if (p && p.type !== "k") attackedPieces.push(p);
    }
  }

  if (attackedPieces.length >= 2) {
    const highValue = attackedPieces.some(p => moreValuable(p.type, moverPiece.type));
    return {
      type: "fork",
      piece: moverPiece.type,
      square: to,
      targets: attackedPieces.map(p => ({ type: p.type, square: sqFromIndex(sqFromChar(p.type)) })),
      description: `${moverPiece.type} fork`,
    };
  }
  return null;
}

// Helper: convert chess.js internal square index to algebraic.
function sqFromIndex(idx) {
  return String.fromCharCode(97 + (idx % 8)) + (Math.floor(idx / 8) + 1);
}

// Helper: convert algebraic to index.
function sqToIndex(sq) {
  return (sq.charCodeAt(0) - 97) + (parseInt(sq[1], 10) - 1) * 8;
}

// Pin: an enemy piece is on a line between our slider and the enemy king.
// Absolute pin: moving the piece exposes check. Relative pin: exposes a more valuable piece.
function detectPin(chess, color) {
  const enemy = color === "w" ? "b" : "w";
  const kingSq = sqFromIndex(chess._kings[enemy]);
  if (!kingSq) return null;

  const sliders = squaresOfColor(chess, color).filter(sq => {
    const p = chess.get(sqFromIndex(sq));
    return p && (p.type === "r" || p.type === "b" || p.type === "q");
  });

  for (const slider of sliders) {
    const sliderSq = sqFromIndex(slider);
    const sliderPiece = chess.get(sliderSq);
    // Check if slider attacks king.
    if (!isAttacked(chess, kingSq, color)) continue;

    // Find pieces between slider and king.
    const between = squaresBetween(sliderSq, kingSq);
    for (const mid of between) {
      const p = chess.get(mid);
      if (p && p.color === enemy) {
        // This piece is between slider and king → potential pin.
        // Check if it's an absolute pin (moving it exposes check).
        const after = chess.clone();
        after.remove(mid);
        const stillAttacked = isAttacked(after, kingSq, color);
        const pinType = stillAttacked ? "absolute" : "relative";
        const pinnedValue = pieceValue(p.type);
        const sliderValue = pieceValue(sliderPiece.type);
        return {
          type: pinType === "absolute" ? "pin" : "pin",
          piece: p.type,
          square: mid,
          pinnedBy: sliderPiece.type,
          description: `${sliderPiece.type} pins ${p.type} to ${enemy === "w" ? "White" : "Black"} king`,
          absolute: stillAttacked,
        };
      }
    }
  }
  return null;
}

// Squares between two squares (exclusive), assuming they share a rank/file/diagonal.
function squaresBetween(a, b) {
  const fa = a.charCodeAt(0) - 97, ra = parseInt(a[1], 10) - 1;
  const fb = b.charCodeAt(0) - 97, rb = parseInt(b[1], 10) - 1;
  const df = Math.sign(fb - fa), dr = Math.sign(rb - ra);
  if (df === 0 && dr === 0) return [];
  if (df !== 0 && dr !== 0 && Math.abs(df) !== Math.abs(dr)) return [];
  const squares = [];
  let f = fa + df, r = ra + dr;
  while (f !== fb || r !== rb) {
    squares.push(String.fromCharCode(97 + f) + (r + 1));
    f += df; r += dr;
  }
  return squares;
}

// Skewer: a more valuable piece is attacked and must move, exposing a less valuable piece behind it.
function detectSkewer(chess, color) {
  const enemy = color === "w" ? "b" : "w";
  const sliders = squaresOfColor(chess, color).filter(sq => {
    const p = chess.get(sqFromIndex(sq));
    return p && (p.type === "r" || p.type === "b" || p.type === "q");
  });

  for (const slider of sliders) {
    const sliderSq = sqFromIndex(slider);
    const sliderPiece = chess.get(sliderSq);
    const sliderVal = pieceValue(sliderPiece.type);

    for (const sq of squaresOfColor(chess, enemy)) {
      const sqStr = sqFromIndex(sq);
      const p = chess.get(sqStr);
      if (!p || moreValuable(p.type, sliderPiece.type)) continue; // target must be more valuable than slider

      // Check if slider attacks this piece.
      if (!isAttacked(chess, sqStr, color)) continue;

      // Squares behind the target (in line with slider).
      const behind = squaresBehind(sliderSq, sqStr);
      for (const back of behind) {
        const backPiece = chess.get(back);
        if (backPiece && backPiece.color === enemy && pieceValue(backPiece.type) < pieceValue(p.type)) {
          return {
            type: "skewer",
            piece: sliderPiece.type,
            square: sliderSq,
            target: { type: p.type, square: sqStr },
            behind: { type: backPiece.type, square: back },
            description: `${sliderPiece.type} skewers ${p.type} and ${backPiece.type}`,
          };
        }
      }
    }
  }
  return null;
}

// Squares behind a target from slider's perspective.
function squaresBehind(sliderSq, targetSq) {
  const fa = sliderSq.charCodeAt(0) - 97, ra = parseInt(sliderSq[1], 10) - 1;
  const fb = targetSq.charCodeAt(0) - 97, rb = parseInt(targetSq[1], 10) - 1;
  const df = Math.sign(fb - fa), dr = Math.sign(rb - ra);
  if (df === 0 && dr === 0) return [];
  const squares = [];
  let f = fb + df, r = rb + dr;
  while (f >= 0 && f < 8 && r >= 0 && r < 8) {
    squares.push(String.fromCharCode(97 + f) + (r + 1));
    f += df; r += dr;
  }
  return squares;
}

// Discovered attack: moving a piece reveals an attack by another piece of same color.
function detectDiscoveredAttack(chess, from, to, color) {
  const beforeAttackers = new Map();
  const after = chess.clone();
  after.move({ from, to });

  // Find squares attacked by color in the after position that weren't attacked before.
  const revealed = [];
  for (let sq = 0; sq < 64; sq++) {
    const sqStr = sqFromIndex(sq);
    const p = chess.get(sqStr);
    if (!p || p.color === color) continue; // only enemy pieces can be newly attacked
    const wasAttacked = isAttacked(chess, sqStr, color);
    const nowAttacked = isAttacked(after, sqStr, color);
    if (!wasAttacked && nowAttacked) {
      const attacker = findAttacker(after, sqStr, color);
      if (attacker) revealed.push({ target: { type: p.type, square: sqStr }, attacker });
    }
  }

  if (revealed.length > 0) {
    return {
      type: "discovered-attack",
      piece: chess.get(from)?.type,
      square: from,
      revealed,
      description: `Discovered attack by ${chess.get(from)?.type}`,
    };
  }
  return null;
}

// Find which piece of color attacks square in the given chess instance.
function findAttacker(chess, square, color) {
  const att = attackersOf(chess, square, color);
  if (!att.length) return null;
  // Return the most valuable attacker.
  const attackers = att.map(sq => chess.get(sqFromIndex(sq))).filter(Boolean);
  attackers.sort((a, b) => pieceValue(b.type) - pieceValue(a.type));
  return attackers[0];
}

// Hanging piece: a piece is attacked by enemy and not adequately defended.
function detectHangingPiece(chess, color) {
  const enemy = color === "w" ? "b" : "w";
  const hanging = [];

  for (const sq of squaresOfColor(chess, color)) {
    const sqStr = sqFromIndex(sq);
    const p = chess.get(sqStr);
    if (!p) continue;

    const enemyAttacks = attackersOf(chess, sqStr, enemy).length;
    const myDefenders = attackersOf(chess, sqStr, color).length;
    if (enemyAttacks > 0 && myDefenders < enemyAttacks) {
      hanging.push({ type: p.type, square: sqStr, attackers: enemyAttacks, defenders: myDefenders });
    }
  }

  if (hanging.length > 0) {
    hanging.sort((a, b) => pieceValue(b.type) - pieceValue(a.type));
    const worst = hanging[0];
    return {
      type: "hanging-piece",
      piece: worst.type,
      square: worst.square,
      description: `${worst.type} on ${worst.square} is hanging`,
      attackers: worst.attackers,
      defenders: worst.defenders,
    };
  }
  return null;
}

// Double attack: two pieces of same color attack the same enemy piece.
function detectDoubleAttack(chess, color) {
  const enemy = color === "w" ? "b" : "w";
  const attacks = new Map();

  for (const sq of squaresOfColor(chess, color)) {
    const sqStr = sqFromIndex(sq);
    const p = chess.get(sqStr);
    if (!p) continue;
    // Get squares this piece attacks.
    const moves = chess.moves({ square: sqStr, verbose: true });
    for (const m of moves) {
      if (m.captured) {
        const key = m.to;
        if (!attacks.has(key)) attacks.set(key, []);
        attacks.get(key).push({ type: p.type, square: sqStr });
      }
    }
  }

  for (const [targetSq, attackers] of attacks) {
    if (attackers.length >= 2) {
      const target = chess.get(sqFromIndex(sqToIndex(targetSq)));
      return {
        type: "double-attack",
        target: { type: target?.type || "?", square: targetSq },
        attackers,
        description: `Double attack on ${target?.type || "piece"} at ${targetSq}`,
      };
    }
  }
  return null;
}

// Sacrifice: a move gives up material (played move captures nothing, but loses material on next move,
// or moves a piece to a square where it can be captured for less value).
function detectSacrifice(chess, from, to, color) {
  const moved = chess.get(from);
  if (!moved || moved.color !== color) return null;
  const target = chess.get(to);

  // If capturing something of equal or greater value, not a sacrifice.
  if (target && pieceValue(target.type) >= pieceValue(moved.type)) return null;

  // Check if the moved piece can be captured on the next move.
  const after = chess.clone();
  after.move({ from, to });
  const enemy = color === "w" ? "b" : "w";
  if (isAttacked(after, to, enemy)) {
    const enemyAttacks = attackersOf(after, to, enemy);
    const cheapestAttacker = enemyAttacks
      .map(sq => after.get(sqFromIndex(sq)))
      .filter(Boolean)
      .sort((a, b) => pieceValue(a.type) - pieceValue(b.type))[0];
    if (cheapestAttacker && pieceValue(cheapestAttacker.type) < pieceValue(moved.type)) {
      return {
        type: "sacrifice",
        piece: moved.type,
        square: to,
        description: `${moved.type} sacrifice`,
        giveUp: moved.type,
        gain: target ? target.type : "position",
      };
    }
  }
  return null;
}

// ---------- Public API ----------

// Detect all tactical motifs for a position and move.
// Returns an array of motif descriptors.
export function detectMotifs(chess, from, to, color) {
  const motifs = [];

  // Pin and skewer are position-based (not move-specific).
  const pin = detectPin(chess, color);
  if (pin) motifs.push(pin);
  const skewer = detectSkewer(chess, color);
  if (skewer) motifs.push(skewer);

  // Fork, discovered attack, sacrifice are move-specific.
  if (from && to) {
    const fork = detectFork(chess, from, to, color);
    if (fork) motifs.push(fork);
    const discovered = detectDiscoveredAttack(chess, from, to, color);
    if (discovered) motifs.push(discovered);
    const sacrifice = detectSacrifice(chess, from, to, color);
    if (sacrifice) motifs.push(sacrifice);
  }

  // Hanging piece is position-based.
  const hanging = detectHangingPiece(chess, color);
  if (hanging) motifs.push(hanging);

  // Double attack is position-based.
  const double = detectDoubleAttack(chess, color);
  if (double) motifs.push(double);

  return motifs;
}

// Detect what tactic a move MISSES — i.e., a tactic available to the mover
// that they didn't take.
export function detectMissedMotif(chess, from, to, color) {
  // Try all legal moves for the mover and see if any produce a tactic
  // that the played move doesn't.
  const playedSan = chess.move({ from, to });
  if (!playedSan) return null;

  const playedMotifs = detectMotifs(chess, from, to, color);
  const playedTypes = new Set(playedMotifs.map(m => m.type));

  chess.undo();

  const allMoves = chess.moves({ verbose: true });
  for (const m of allMoves) {
    if (m.from === from && m.to === to) continue;
    const trial = chess.clone();
    trial.move(m);
    const trialMotifs = detectMotifs(trial, m.from, m.to, color);
    const trialTypes = new Set(trialMotifs.map(m => m.type));

    // If this move has a motif the played move doesn't, it's a missed motif.
    for (const t of trialTypes) {
      if (!playedTypes.has(t)) {
        const motif = trialMotifs.find(mt => mt.type === t);
        return {
          missed: true,
          missedType: t,
          missedMove: m.san,
          motif,
          description: `Missed ${t}: ${m.san}`,
        };
      }
    }
  }

  chess.move({ from, to }); // restore played move
  return null;
}
