// Post-game analysis of the player's moves: accuracy (same win-probability
// method Lichess uses), average centipawn loss, and counts of inaccuracies,
// mistakes and blunders. Used to show whether the player is improving.
import { Chess } from './chessutil.js';
import { MATE } from './engine.js';

const clampCp = (cp) => Math.max(-1500, Math.min(1500, cp));
export const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clampCp(cp))) - 1);
export function moveAccuracy(wpBefore, wpAfter) {
  const a = 103.1668 * Math.exp(-0.04354 * Math.max(0, wpBefore - wpAfter)) - 3.1669;
  return Math.max(0, Math.min(100, a));
}

// Memoised analyser shared between pupil learning and player analysis.
export function makeAnalyser(engine, depth = 11) {
  const memo = new Map();
  return async (fen) => {
    const key = fen.split(' ').slice(0, 4).join(' ');
    if (memo.has(key)) return memo.get(key);
    const c = new Chess(fen);
    let v;
    if (c.isCheckmate()) v = -MATE;
    else if (c.isGameOver()) v = 0;
    else v = (await engine.analyse(fen, { depth }))[0]?.score ?? 0;
    memo.set(key, v);
    return v;
  };
}

/**
 * history: chess.js verbose history (with .before/.after FEN)
 * Returns { accuracy, acpl, inaccuracies, mistakes, blunders, moves } for `color`.
 */
export async function analysePlayer(history, color, analyse, onProgress) {
  const mine = history.map((h, i) => ({ h, i })).filter((x) => x.h.color === color);
  if (!mine.length) return null;
  let accSum = 0, cplSum = 0, inacc = 0, mist = 0, blun = 0, n = 0;
  for (let k = 0; k < mine.length; k++) {
    const { h } = mine[k];
    const before = await analyse(h.before); // mover's view
    const after = -(await analyse(h.after)); // back to mover's view
    const loss = Math.max(0, clampCp(before) - clampCp(after));
    const wpB = winPct(before), wpA = winPct(after);
    accSum += moveAccuracy(wpB, wpA);
    cplSum += Math.min(loss, 1000);
    const drop = wpB - wpA;
    if (drop >= 30) blun++;
    else if (drop >= 20) mist++;
    else if (drop >= 10) inacc++;
    n++;
    onProgress?.((k + 1) / mine.length);
  }
  return { accuracy: Math.round(accSum / n), acpl: Math.round(cplSum / n), inaccuracies: inacc, mistakes: mist, blunders: blun, moves: n };
}
