import { Chess } from './vendor/chess.js';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const VAL = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const FILES = 'abcdefgh';

export const placementOf = (fen) => fen.split(' ')[0];

// 64-char array, index 0 = a8 … 63 = h1 (FEN order). '.' = empty
export function expand(placement) {
  const out = [];
  for (const row of placement.split('/')) {
    for (const c of row) {
      if (c >= '1' && c <= '8') for (let i = 0; i < +c; i++) out.push('.');
      else out.push(c);
    }
  }
  return out;
}
export function compress(arr) {
  const rows = [];
  for (let r = 0; r < 8; r++) {
    let s = '', e = 0;
    for (let f = 0; f < 8; f++) {
      const c = arr[r * 8 + f];
      if (c === '.') e++;
      else { if (e) { s += e; e = 0; } s += c; }
    }
    if (e) s += e;
    rows.push(s);
  }
  return rows.join('/');
}
export const rotate180 = (placement) => compress(expand(placement).reverse());

export function isValidPlacement(p) {
  if (typeof p !== 'string') return false;
  const rows = p.split('/');
  if (rows.length !== 8) return false;
  for (const r of rows) {
    let n = 0;
    for (const c of r) {
      if (c >= '1' && c <= '8') n += +c;
      else if ('pnbrqkPNBRQK'.includes(c)) n++;
      else return false;
    }
    if (n !== 8) return false;
  }
  return true;
}

export const idxToSq = (i) => FILES[i % 8] + (8 - Math.floor(i / 8));

export function diffSquares(a, b) {
  const A = expand(a), B = expand(b), out = [];
  for (let i = 0; i < 64; i++) if (A[i] !== B[i]) out.push(idxToSq(i));
  return out;
}

/**
 * Find which legal move turns the current position into the observed placement.
 * Returns { status: 'ok', move } | { status: 'nochange' } |
 *         { status: 'mismatch', diff, suggestions: [{move, diff}] }
 */
export function detectMove(game, observed) {
  const before = placementOf(game.fen());
  if (observed === before) return { status: 'nochange' };
  const moves = game.moves({ verbose: true });
  const scored = [];
  for (const m of moves) {
    game.move(m);
    const p = placementOf(game.fen());
    game.undo();
    if (p === observed) return { status: 'ok', move: m };
    scored.push({ move: m, diff: diffSquares(p, observed).length, placement: p });
  }
  scored.sort((x, y) => x.diff - y.diff);
  // Promotion seen as a different piece (e.g. user put a rook for a queen)
  const promo = scored.filter((s) => s.move.promotion && s.diff === 1);
  if (promo.length) {
    const sq = diffSquares(promo[0].placement, observed)[0];
    if (sq === promo[0].move.to) {
      const obsPiece = expand(observed)[FILES.indexOf(sq[0]) + (8 - +sq[1]) * 8];
      const exact = promo.find((s) => s.move.promotion === obsPiece.toLowerCase());
      if (exact) return { status: 'ok', move: exact.move };
    }
  }
  const best = scored.length ? scored[0].diff : 99;
  return {
    status: 'mismatch',
    diff: diffSquares(before, observed),
    suggestions: scored.filter((s) => s.diff <= Math.max(2, best)).slice(0, 4),
  };
}

export const uciOf = (m) => m.from + m.to + (m.promotion || '');

export function moveFromUci(game, uci) {
  try {
    return game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return null;
  }
}

// Position key without move counters (for memory/books)
export function posKey(fen) {
  const p = fen.split(' ');
  return `${p[0]} ${p[1]} ${p[2]} ${p[3]}`;
}

export function material(game, color) {
  let s = 0;
  for (const row of game.board()) for (const sq of row) if (sq && sq.color === color) s += VAL[sq.type];
  return s;
}

// Static material balance from `color` point of view
export const materialBalance = (game, color) => material(game, color) - material(game, color === 'w' ? 'b' : 'w');

// Simple static-exchange view: pieces of `color` that are attacked and not adequately defended.
export function hangingPieces(game, color) {
  const opp = color === 'w' ? 'b' : 'w';
  const out = [];
  for (const row of game.board()) {
    for (const sq of row) {
      if (!sq || sq.color !== color || sq.type === 'k') continue;
      const attackers = game.attackers(sq.square, opp);
      if (!attackers.length) continue;
      const defenders = game.attackers(sq.square, color);
      const minAtt = Math.min(...attackers.map((s) => VAL[game.get(s).type] || 0));
      if (!defenders.length || minAtt < VAL[sq.type]) out.push({ square: sq.square, type: sq.type, value: VAL[sq.type] });
    }
  }
  return out;
}

export function phase(game) {
  // 0 opening … 1 endgame
  let np = 0;
  for (const row of game.board()) for (const sq of row) if (sq && sq.type !== 'p' && sq.type !== 'k') np += VAL[sq.type];
  return 1 - Math.min(1, np / 6200);
}

export function gameResult(game) {
  if (game.isCheckmate()) return game.turn() === 'w' ? '0-1' : '1-0';
  if (game.isDraw() || game.isStalemate() || game.isThreefoldRepetition() || game.isInsufficientMaterial()) return '1/2-1/2';
  return null;
}

export function drawReason(game) {
  if (game.isStalemate()) return 'stallo';
  if (game.isThreefoldRepetition()) return 'triplice ripetizione';
  if (game.isInsufficientMaterial()) return 'materiale insufficiente';
  if (game.isDrawByFiftyMoves()) return 'regola delle 50 mosse';
  return 'patta';
}

export { Chess };
