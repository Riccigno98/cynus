// Plan the arm moves that turn any arrangement of pieces on the board into a
// target arrangement (normally the starting position).
// Uses only moves onto EMPTY squares, so the robot's forced move never captures
// (a capture would throw the piece off the board).
import { expand, idxToSq, START_FEN } from './chessutil.js';

export const START_PLACEMENT = START_FEN.split(' ')[0];
const FILES = 'abcdefgh';
const NAMES = { p: 'pedone', n: 'cavallo', b: 'alfiere', r: 'torre', q: 'donna', k: 're' };

const sqXY = (i) => [i % 8, Math.floor(i / 8)];
function dist(a, b) {
  const [ax, ay] = sqXY(a), [bx, by] = sqXY(b);
  return Math.hypot(ax - bx, ay - by);
}

export function countPieces(arr) {
  const c = {};
  for (const x of arr) if (x !== '.') c[x] = (c[x] || 0) + 1;
  return c;
}

export function describePiece(sym, n = 1) {
  const color = sym === sym.toUpperCase() ? 'bianc' : 'ner';
  const name = NAMES[sym.toLowerCase()];
  const plural = { pedone: 'pedoni', cavallo: 'cavalli', alfiere: 'alfieri', torre: 'torri', donna: 'donne', re: 're' }[name];
  if (n === 1) return `1 ${name} ${color}${name === 'torre' || name === 'donna' ? 'a' : 'o'}`;
  return `${n} ${plural} ${color}${name === 'torre' || name === 'donna' ? 'e' : 'i'}`;
}

/**
 * current, target: FEN placements. Returns
 * { ok, moves: [{from, to, piece}], missing: {sym: n}, extra: {sym: n} }
 */
export function planArrangement(current, target = START_PLACEMENT) {
  const A = expand(current), T = expand(target);
  const have = countPieces(A), need = countPieces(T);
  const missing = {}, extra = {};
  for (const k of new Set([...Object.keys(have), ...Object.keys(need)])) {
    const d = (need[k] || 0) - (have[k] || 0);
    if (d > 0) missing[k] = d;
    if (d < 0) extra[k] = -d;
  }
  if (Object.keys(missing).length || Object.keys(extra).length) return { ok: false, moves: [], missing, extra };

  const moves = [];
  const apply = (from, to) => {
    moves.push({ from: idxToSq(from), to: idxToSq(to), piece: A[from] });
    A[to] = A[from];
    A[from] = '.';
  };
  const correct = (i) => A[i] === T[i];

  for (let guard = 0; guard < 400; guard++) {
    // 1) direct placement: an empty target square gets a matching misplaced piece (nearest)
    let best = null;
    for (let s = 0; s < 64; s++) {
      if (A[s] !== '.' || T[s] === '.') continue;
      for (let q = 0; q < 64; q++) {
        if (A[q] !== T[s] || correct(q)) continue;
        const d = dist(q, s);
        if (!best || d < best.d) best = { q, s, d };
      }
    }
    if (best) { apply(best.q, best.s); continue; }

    // 2) every remaining wrong square is occupied by a wrong piece: park one blocker
    let blocker = null;
    for (let s = 0; s < 64; s++) {
      if (T[s] === '.' || correct(s) || A[s] === '.') continue;
      blocker = s;
      break;
    }
    if (blocker == null) {
      // pieces left on squares that must be empty (only possible if counts mismatch) → done
      break;
    }
    // prefer an empty square that must stay empty in the target, nearest to the blocker
    let park = null;
    for (let e = 0; e < 64; e++) {
      if (A[e] !== '.') continue;
      const score = dist(blocker, e) + (T[e] === '.' ? 0 : 20);
      if (park == null || score < park.score) park = { e, score };
    }
    if (!park) break;
    apply(blocker, park.e);
  }

  const ok = A.every((x, i) => x === T[i]);
  return { ok, moves: compact(moves), missing, extra };
}

// Merge "x→y, then y→z" of the same piece into "x→z" when y is a temporary parking.
function compact(moves) {
  const out = [];
  for (const m of moves) {
    const prev = out[out.length - 1];
    if (prev && prev.to === m.from && prev.piece === m.piece) { prev.to = m.to; if (prev.from === prev.to) out.pop(); continue; }
    out.push({ ...m });
  }
  return out;
}

// "il cavallo bianco", "l'alfiere nero", "la torre bianca"…
export function pieceWithArticle(sym) {
  const white = sym === sym.toUpperCase();
  const name = NAMES[sym.toLowerCase()];
  const fem = name === 'torre' || name === 'donna';
  const art = fem ? 'la ' : name === 'alfiere' ? "l'" : 'il ';
  return `${art}${name} ${white ? 'bianc' : 'ner'}${fem ? 'a' : 'o'}`;
}
// "un cavallo nero", "una torre bianca"
export function pieceIndef(sym) {
  const name = NAMES[sym.toLowerCase()];
  const fem = name === 'torre' || name === 'donna';
  return `${fem ? 'una' : 'un'} ${name} ${sym === sym.toUpperCase() ? 'bianc' : 'ner'}${fem ? 'a' : 'o'}`;
}
export { FILES };
