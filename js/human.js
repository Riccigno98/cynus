// Human-like move selection.
// Idea: the engine scores every legal move at a shallow, rating-dependent depth.
// A human of rating R picks moves with probability ∝ exp(-loss / T(R)) × "naturalness",
// where naturalness models what people actually look at (captures, checks, threats,
// development, castling…). With a rating-dependent chance the player suffers
// "tunnel vision" and plays a natural-looking move judged only by what it grabs,
// which is how real club blunders happen (taking a defended pawn, missing a fork…).
import { VAL, hangingPieces, phase, uciOf } from './chessutil.js';
import { bookMove } from './book.js';
import { MATE } from './engine.js';
import { random, weightedPick, clamp } from './util.js';

export function paramsForElo(elo, over = {}) {
  const depth = elo < 600 ? 3 : elo < 900 ? 4 : elo < 1200 ? 5 : elo < 1500 ? 7 : elo < 1800 ? 9 : elo < 2100 ? 11 : 13;
  return {
    elo,
    depth,
    multipv: elo < 1400 ? 80 : elo < 1800 ? 18 : 10,
    T: 900 * Math.exp(-elo / 420), // centipawn temperature
    blunder: 0.36 * Math.exp(-elo / 580), // chance per move of tunnel vision
    greed: elo < 900 ? 1.2 : elo < 1400 ? 0.7 : 0.35, // attraction to captures
    aggression: 0.5, // attraction to checks
    safety: 1, // love for castling / king safety
    queenLove: elo < 900 ? 1.6 : 1.0, // beginners move the queen early
    bookPly: elo < 700 ? 2 : elo < 1000 ? 4 : elo < 1300 ? 6 : elo < 1600 ? 10 : elo < 1900 ? 14 : 18,
    bookFaith: elo < 700 ? 0.5 : elo < 1200 ? 0.75 : 0.92,
    bookTags: {},
    speed: 1, // think-time multiplier
    resignCp: elo >= 1000 ? 700 : null,
    ...over,
  };
}

// --- naturalness -----------------------------------------------------------
export function naturalness(game, m, p, ctx) {
  const ply = ctx.ply;
  const ph = ctx.phase;
  let w = 1;
  const opening = ply < 20 && ph < 0.35;
  if (m.captured) {
    w *= 1 + (p.greed * VAL[m.captured]) / 300;
    if (ctx.lastTo && m.to === ctx.lastTo) w *= 2.2; // recapture: the most "obvious" move
  }
  if (m.san.includes('+')) w *= 1 + p.aggression * 0.9;
  if (m.san.includes('#')) w *= 3;
  if (ctx.threatened.has(m.from)) w *= 1.9; // move the attacked piece away
  if (m.flags.includes('k') || m.flags.includes('q')) w *= opening ? 1.8 * p.safety : 1.3;
  if (m.piece === 'k' && !m.flags.includes('k') && !m.flags.includes('q')) w *= ph > 0.6 ? 1.3 : 0.35;
  if (opening) {
    const backRank = m.color === 'w' ? '1' : '8';
    if ((m.piece === 'n' || m.piece === 'b') && m.from[1] === backRank) w *= 1.6;
    if (m.piece === 'q') w *= 0.7 * p.queenLove;
    if (ctx.movedPieces.has(m.from)) w *= 0.65; // same piece twice
    if (m.piece === 'p' && 'de'.includes(m.from[0]) && ply < 8) w *= 1.4;
    if (m.piece === 'p' && 'abgh'.includes(m.from[0])) w *= 0.7;
  }
  if (m.piece === 'n' && 'ah'.includes(m.to[0])) w *= 0.75;
  // backwards moves look less natural
  const dir = m.color === 'w' ? 1 : -1;
  if (m.piece !== 'p' && (+m.to[1] - +m.from[1]) * dir < 0 && !ctx.threatened.has(m.from)) w *= 0.8;
  if (m.promotion) w *= m.promotion === 'q' ? 3 : 0.05;
  return w;
}

function buildCtx(game) {
  const hist = game.history({ verbose: true });
  const me = game.turn();
  const moved = new Set();
  for (const h of hist) if (h.color === me) moved.add(h.to);
  return {
    ply: hist.length,
    phase: phase(game),
    lastTo: hist.length ? hist[hist.length - 1].to : null,
    threatened: new Set(hangingPieces(game, me).map((x) => x.square)),
    movedPieces: moved,
    historyUci: hist.map(uciOf),
  };
}

// --- think time --------------------------------------------------------------
export function thinkTime(p, { complexity, obvious, inBook, ply, myTimeMs, incMs = 0 }) {
  if (p.speed <= 0) return 0;
  let base;
  if (inBook) base = 600 + random() * 1500;
  else if (obvious) base = 700 + random() * 1300;
  else base = 1500 + complexity * 900 + random() * 3000;
  if (ply < 6) base *= 0.6;
  base *= p.speed;
  if (myTimeMs != null && isFinite(myTimeMs)) {
    const budget = myTimeMs / 25 + incMs * 0.8;
    base = Math.min(base, Math.max(300, budget));
  }
  return Math.round(clamp(base, 250, 20000));
}

/**
 * Choose a move like a human of the persona's strength.
 * ctx: { myTimeMs, incMs }
 * Returns { uci, eval (cp, mover view), thinkMs, book, blunder }
 */
export async function humanMove(game, engine, p, timing = {}) {
  const ctx = buildCtx(game);
  const legal = game.moves({ verbose: true });
  if (!legal.length) return null;

  // 1) opening knowledge
  const bm = bookMove(ctx.historyUci, { tags: p.bookTags, maxPly: p.bookPly, faithfulness: p.bookFaith });
  if (bm && legal.some((m) => uciOf(m) === bm.move)) {
    return { uci: bm.move, eval: null, thinkMs: thinkTime(p, { inBook: true, ply: ctx.ply, ...timing }), book: bm.name, blunder: false };
  }
  if (legal.length === 1) {
    return { uci: uciOf(legal[0]), eval: null, thinkMs: thinkTime(p, { obvious: true, ply: ctx.ply, ...timing }), book: null, blunder: false };
  }

  // 2) engine view of every candidate
  const lines = await engine.analyse(game.fen(), { depth: p.depth, multipv: Math.min(p.multipv, legal.length) });
  const byMove = new Map(lines.map((l) => [l.move, l.score]));
  const best = lines.length ? lines[0].score : 0;
  const worstSeen = lines.length ? lines[lines.length - 1].score : 0;

  let T = p.T;
  let blunderP = p.blunder;
  const lowTime = timing.myTimeMs != null && timing.myTimeMs < 30000;
  if (lowTime) { T *= 1.8; blunderP *= 2; }
  // Winning big makes people relax; losing makes them try tricks
  if (best > 400 && best < MATE - 2000) T *= 1.2;

  const cands = legal.map((m) => {
    const u = uciOf(m);
    const s = byMove.has(u) ? byMove.get(u) : worstSeen - 120;
    const loss = clamp(best - s, 0, 1200);
    const nat = naturalness(game, m, p, ctx);
    return { m, u, s, loss, nat };
  });

  const close = cands.filter((c) => c.loss <= 40).length;
  const obvious = cands.length > 1 && lines.length > 1 && lines[0].score - lines[1].score > 250;

  let pick, blunder = false;
  if (!obvious && random() < blunderP) {
    // tunnel vision: judge by immediate material only, weighted by how natural it looks
    blunder = true;
    const ws = cands.map((c) => c.nat * Math.exp(((c.m.captured ? VAL[c.m.captured] : 0) + (c.m.promotion ? 800 : 0)) / 220));
    pick = weightedPick(cands, ws);
  } else {
    const ws = cands.map((c) => Math.exp(-c.loss / T) * c.nat);
    pick = weightedPick(cands, ws);
  }

  const thinkMs = thinkTime(p, { complexity: Math.min(close, 6), obvious, inBook: false, ply: ctx.ply, ...timing });
  return { uci: pick.u, eval: best, chosenEval: pick.s, loss: pick.loss, thinkMs, book: null, blunder };
}
