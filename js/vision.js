// Making the robot's camera readings robust.
//
// 1) Consensus over several scans: for each square, a piece seen in ANY scan
//    means "occupied" (never treat a doubtful square as empty: the arm could
//    drop a piece onto another one). The piece type is the majority vote.
// 2) User-confirmed corrections ("patches"): if the camera keeps misreading a
//    square (e.g. a knight on b8 seen as empty or as a bishop), the user tells
//    the app once; later scans are corrected as long as the board there has not
//    changed.
import { expand, compress, idxToSq } from './chessutil.js';

const sqIdx = (sq) => (8 - +sq[1]) * 8 + 'abcdefgh'.indexOf(sq[0]);

export function consensus(placements) {
  const arrs = placements.map(expand);
  const out = [];
  const uncertain = [];
  for (let i = 0; i < 64; i++) {
    const votes = {};
    for (const a of arrs) votes[a[i]] = (votes[a[i]] || 0) + 1;
    const pieces = Object.entries(votes).filter(([k]) => k !== '.').sort((x, y) => y[1] - x[1]);
    out.push(pieces.length ? pieces[0][0] : '.');
    if (Object.keys(votes).length > 1) uncertain.push(idxToSq(i));
  }
  return { placement: compress(out), uncertain };
}

// patches: { sq: { real: 'n' | '.', readAs: '.' | 'b' } }
// expected: placement that the board should show at those squares right now.
export function applyPatches(observed, patches, expected) {
  if (!patches || !Object.keys(patches).length) return observed;
  const o = expand(observed), e = expected ? expand(expected) : null;
  for (const [sq, p] of Object.entries(patches)) {
    const i = sqIdx(sq);
    if (o[i] !== p.readAs) continue; // camera now reads something else: trust it
    if (e && e[i] !== p.real) continue; // the board changed there: patch no longer applies
    o[i] = p.real;
  }
  return compress(o);
}

/**
 * When the counts of pieces don't match what must be on the board, guess the
 * likely misreads. Returns [{ sq, readAs, likely }] for the UI to propose.
 * expectedCounts: { 'N': 2, 'p': 8, … }
 */
export function misreadCandidates(placement, expectedCounts, uncertain = [], target = null) {
  const a = expand(placement);
  const have = {};
  for (const x of a) if (x !== '.') have[x] = (have[x] || 0) + 1;
  const missing = [], extra = [];
  for (const k of new Set([...Object.keys(have), ...Object.keys(expectedCounts)])) {
    const d = (expectedCounts[k] || 0) - (have[k] || 0);
    for (let i = 0; i < d; i++) missing.push(k);
    for (let i = 0; i < -d; i++) extra.push(k);
  }
  const out = [];
  const unc = new Set(uncertain);
  // a piece of type "extra" that is really one of the missing ones (same colour first)
  for (const m of missing) {
    const sameColour = (x) => (x === x.toUpperCase()) === (m === m.toUpperCase());
    for (let i = 0; i < 64; i++) {
      if (extra.includes(a[i])) out.push({ sq: idxToSq(i), readAs: a[i], likely: m, score: (sameColour(a[i]) ? 2 : 0) + (unc.has(idxToSq(i)) ? 3 : 0) });
    }
  }
  // a missing piece the camera does not see at all: most likely on an empty
  // square where that piece belongs in the target position (e.g. a knight on b8)
  if (target) {
    const t = expand(target);
    for (const m of new Set(missing)) {
      for (let i = 0; i < 64; i++) {
        if (a[i] === '.' && t[i] === m) out.push({ sq: idxToSq(i), readAs: '.', likely: m, score: 1 + (unc.has(idxToSq(i)) ? 3 : 0) });
      }
    }
  }
  out.sort((x, y) => y.score - x.score);
  return { missing, extra, candidates: out };
}
