// Small human opening repertoire. Lines are SAN; validated by tests/run.mjs.
// tags let personas prefer styles: 'open', 'solid', 'sharp', 'gambit', 'beginner'.
import { Chess } from './vendor/chess.js';
import { random, weightedPick } from './util.js';

export const LINES = [
  // 1.e4 e5
  { name: 'Partita Italiana', tags: ['open', 'beginner'], san: 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O' },
  { name: 'Italiana — Giuoco Pianissimo', tags: ['open', 'solid'], san: 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 Nf6 O-O d6 c3 O-O' },
  { name: 'Difesa dei due cavalli', tags: ['open', 'sharp'], san: 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5 Bb5+ c6' },
  { name: 'Spagnola — Chiusa', tags: ['open', 'solid'], san: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O' },
  { name: 'Spagnola — Berlinese', tags: ['solid'], san: 'e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 d4 Nd6 Bxc6 dxc6 dxe5 Nf5' },
  { name: 'Spagnola — Cambio', tags: ['open'], san: 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6 O-O f6 d4 exd4 Nxd4' },
  { name: 'Partita Scozzese', tags: ['open'], san: 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nxc6 bxc6 e5 Qe7' },
  { name: 'Gambetto di Re', tags: ['gambit', 'sharp'], san: 'e4 e5 f4 exf4 Nf3 g5 h4 g4 Ne5' },
  { name: 'Partita Viennese', tags: ['open'], san: 'e4 e5 Nc3 Nf6 f4 d5 fxe5 Nxe4 Nf3 Be7' },
  { name: 'Difesa Petrov', tags: ['solid'], san: 'e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5 Bd3 Nc6' },
  { name: 'Difesa Philidor', tags: ['solid', 'beginner'], san: 'e4 e5 Nf3 d6 d4 Nf6 Nc3 Nbd7 Bc4 Be7 O-O O-O' },
  { name: 'Partita dei quattro cavalli', tags: ['beginner', 'solid'], san: 'e4 e5 Nf3 Nc6 Nc3 Nf6 Bb5 Bb4 O-O O-O d3 d6' },
  { name: 'Apertura del pedone di re — Attacco precoce di donna', tags: ['beginner'], san: 'e4 e5 Qh5 Nc6 Bc4 g6 Qf3 Nf6 Ne2 Bg7' },
  // Sicilian
  { name: 'Siciliana — Najdorf', tags: ['sharp'], san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6' },
  { name: 'Siciliana — Dragone', tags: ['sharp'], san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Bg7 f3 O-O Qd2 Nc6' },
  { name: 'Siciliana — Alapin', tags: ['solid'], san: 'e4 c5 c3 Nf6 e5 Nd5 d4 cxd4 Nf3 Nc6 cxd4 d6' },
  { name: 'Siciliana — Taimanov', tags: ['sharp'], san: 'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6 Nc3 Qc7 Be2 a6 O-O Nf6' },
  { name: 'Siciliana chiusa', tags: ['solid'], san: 'e4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7 d3 d6 f4 e6 Nf3 Nge7' },
  // French / Caro / others
  { name: 'Difesa Francese — Avanzata', tags: ['solid'], san: 'e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3 Qb6 a3 c4' },
  { name: 'Difesa Francese — Winawer', tags: ['sharp'], san: 'e4 e6 d4 d5 Nc3 Bb4 e5 c5 a3 Bxc3+ bxc3 Ne7' },
  { name: 'Difesa Francese — Cambio', tags: ['solid', 'beginner'], san: 'e4 e6 d4 d5 exd5 exd5 Nf3 Nf6 Bd3 Bd6 O-O O-O' },
  { name: 'Caro-Kann — Classica', tags: ['solid'], san: 'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6 h4 h6 Nf3 Nd7' },
  { name: 'Caro-Kann — Avanzata', tags: ['solid'], san: 'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 c5 Be3 Nd7' },
  { name: 'Difesa Scandinava', tags: ['beginner', 'open'], san: 'e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6 Nf3 c6 Bc4 Bf5' },
  { name: 'Difesa Pirc', tags: ['sharp'], san: 'e4 d6 d4 Nf6 Nc3 g6 Be3 Bg7 Qd2 c6 f3 b5' },
  { name: 'Difesa Alekhine', tags: ['sharp'], san: 'e4 Nf6 e5 Nd5 d4 d6 Nf3 Bg4 Be2 e6 O-O Be7' },
  // 1.d4
  { name: 'Gambetto di Donna rifiutato', tags: ['solid'], san: 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 b6' },
  { name: 'Gambetto di Donna accettato', tags: ['open'], san: 'd4 d5 c4 dxc4 Nf3 Nf6 e3 e6 Bxc4 c5 O-O a6' },
  { name: 'Difesa Slava', tags: ['solid'], san: 'd4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5 e3 e6 Bxc4 Bb4' },
  { name: 'Sistema Londra', tags: ['solid', 'beginner'], san: 'd4 d5 Bf4 Nf6 e3 e6 Nf3 c5 c3 Nc6 Nbd2 Bd6 Bg3 O-O' },
  { name: 'Est-Indiana', tags: ['sharp'], san: 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5 O-O Nc6 d5 Ne7' },
  { name: 'Nimzo-Indiana', tags: ['solid'], san: 'd4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5 Nf3 c5 O-O Nc6' },
  { name: 'Ovest-Indiana', tags: ['solid'], san: 'd4 Nf6 c4 e6 Nf3 b6 g3 Ba6 b3 Bb4+ Bd2 Be7' },
  { name: 'Gambetto Benko', tags: ['gambit', 'sharp'], san: 'd4 Nf6 c4 c5 d5 b5 cxb5 a6 bxa6 Bxa6 Nc3 d6' },
  { name: 'Difesa Olandese', tags: ['sharp'], san: 'd4 f5 g3 Nf6 Bg2 e6 Nf3 Be7 O-O O-O c4 d6' },
  { name: 'Partita di pedone di donna', tags: ['beginner', 'solid'], san: 'd4 d5 Nf3 Nf6 e3 e6 Bd3 c5 c3 Nc6 Nbd2 Bd6 O-O O-O' },
  // Flank
  { name: 'Partita Inglese', tags: ['solid'], san: 'c4 e5 Nc3 Nf6 Nf3 Nc6 g3 d5 cxd5 Nxd5 Bg2 Nb6 O-O Be7' },
  { name: 'Apertura Réti', tags: ['solid'], san: 'Nf3 d5 g3 Nf6 Bg2 e6 O-O Be7 d3 O-O Nbd2 c5' },
];

// Compile SAN lines to UCI sequences once.
let compiled = null;
export function compiledLines() {
  if (compiled) return compiled;
  compiled = LINES.map((l) => {
    const g = new Chess();
    const uci = [];
    for (const s of l.san.split(' ')) {
      const m = g.move(s); // throws if a line is broken (caught by tests)
      uci.push(m.from + m.to + (m.promotion || ''));
    }
    return { ...l, uci };
  });
  return compiled;
}

/**
 * Pick a book move for the given move history (UCI list).
 * prefs: { tags: {open: 1.5, ...}, maxPly, faithfulness 0..1 }
 */
export function bookMove(historyUci, { tags = {}, maxPly = 12, faithfulness = 1 } = {}) {
  const ply = historyUci.length;
  if (ply >= maxPly) return null;
  if (random() > faithfulness) return null;
  const cands = new Map();
  for (const l of compiledLines()) {
    if (l.uci.length <= ply) continue;
    let ok = true;
    for (let i = 0; i < ply; i++) if (l.uci[i] !== historyUci[i]) { ok = false; break; }
    if (!ok) continue;
    let w = 1;
    for (const t of l.tags) w *= tags[t] ?? 1;
    const mv = l.uci[ply];
    const prev = cands.get(mv) || { w: 0, names: [] };
    prev.w += w;
    prev.names.push(l.name);
    cands.set(mv, prev);
  }
  if (!cands.size) return null;
  const keys = [...cands.keys()];
  const mv = weightedPick(keys, keys.map((k) => cands.get(k).w));
  return { move: mv, name: cands.get(mv).names[0] };
}

// Name of the opening if the history is still inside the book and unambiguous.
// Callers keep the last non-null value once the game leaves the book.
export function openingName(historyUci) {
  if (historyUci.length < 3) return null;
  const matches = compiledLines().filter((l) => {
    const n = Math.min(historyUci.length, l.uci.length);
    for (let i = 0; i < n; i++) if (l.uci[i] !== historyUci[i]) return false;
    return true;
  });
  if (!matches.length) return null;
  const names = new Set(matches.map((l) => l.name));
  if (names.size === 1) return matches[0].name;
  const fams = new Set(matches.map((l) => l.name.split(' — ')[0]));
  return fams.size === 1 ? [...fams][0] : null;
}
