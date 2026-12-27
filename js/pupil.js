// "L'Allievo" — an opponent that starts as a true beginner and learns from every game.
//
// How it thinks: Stockfish tells the "truth" about each legal move, but the pupil only
// perceives part of it. For every candidate move it blends the engine view with a naive
// beginner view (what does it capture right now? does it follow the principles I know?)
// using its mastery of the concepts involved in that move (hanging pieces, threats,
// mates, tactics, endgames…). Mastery grows only from experience: after each game the
// pupil replays it, finds its own mistakes, understands *why* (concept tags) and gets
// better at exactly those things. It also remembers concrete positions: openings that
// worked (including ones it saw you play) and blunders it must not repeat.
import { Chess, VAL, hangingPieces, phase, posKey, uciOf } from './chessutil.js';
import { MATE } from './engine.js';
import { random, weightedPick, clamp } from './util.js';

export const CONCEPTS = {
  material: { label: 'Valore dei pezzi', desc: 'Contare il materiale, non regalare pezzi, prendere quelli gratis.' },
  hanging: { label: 'Pezzi indifesi', desc: 'Accorgersi quando un pezzo resta senza protezione.' },
  threats: { label: 'Minacce', desc: 'Vedere cosa vuole fare l\'avversario e difendersi.' },
  mate: { label: 'Scacco matto', desc: 'Trovare i matti e accorgersi dei pericoli per il re.' },
  tactics: { label: 'Tattica', desc: 'Forchette, inchiodature, combinazioni di più mosse.' },
  development: { label: 'Sviluppo', desc: 'Far uscire i pezzi, controllare il centro.' },
  kingSafety: { label: 'Sicurezza del re', desc: 'Arroccare e tenere il re al riparo.' },
  endgame: { label: 'Finali', desc: 'Re attivo, promuovere i pedoni, chiudere la partita.' },
};

const PIECE_IT = { p: 'pedone', n: 'cavallo', b: 'alfiere', r: 'torre', q: 'donna', k: 're' };
const ART_IT = { p: 'il mio', n: 'il mio', b: 'il mio', r: 'la mia', q: 'la mia', k: 'il mio' };

export function newPupil(name = 'Nova') {
  return {
    version: 1,
    name,
    createdAt: Date.now(),
    games: 0, wins: 0, losses: 0, draws: 0,
    learnRate: 1,
    maxElo: 2600,
    concepts: { material: 0.12, hanging: 0.03, threats: 0.02, mate: 0.04, tactics: 0.0, development: 0.06, kingSafety: 0.04, endgame: 0.0 },
    openings: {}, // posKey -> { uci: { n, s } }
    mistakes: {}, // posKey -> { uci: count }
    diary: [],
    progress: [], // { t, elo, result }
  };
}

const W = { material: 1.3, hanging: 1.4, threats: 1.2, mate: 0.9, tactics: 1.3, development: 0.6, kingSafety: 0.6, endgame: 0.8 };

export function skillOf(st) {
  let s = 0, w = 0;
  for (const k in W) { s += (st.concepts[k] || 0) * W[k]; w += W[k]; }
  return s / w;
}
export const eloOf = (st) => Math.round(200 + 2400 * Math.pow(skillOf(st), 1.25));

export function levelName(elo) {
  if (elo < 450) return 'Ha appena imparato le regole';
  if (elo < 700) return 'Principiante';
  if (elo < 1000) return 'Giocatore della domenica';
  if (elo < 1300) return 'Dilettante';
  if (elo < 1600) return 'Giocatore di circolo';
  if (elo < 1900) return 'Agonista';
  if (elo < 2200) return 'Esperto / Candidato Maestro';
  return 'Livello Maestro';
}

// Tags: which concepts are needed to judge this move correctly.
export function moveTags(game, m) {
  const me = m.color, opp = me === 'w' ? 'b' : 'w';
  const tags = new Set();
  const myHangBefore = hangingPieces(game, me);
  const oppHang = hangingPieces(game, opp);
  game.move(m);
  const myHangAfter = hangingPieces(game, me);
  const givesMate = game.isCheckmate();
  game.undo();
  const before = new Set(myHangBefore.map((h) => h.square));
  if (myHangAfter.some((h) => !before.has(h.square) || h.square === m.to)) tags.add('hanging');
  if (myHangBefore.length && myHangAfter.some((h) => before.has(h.square) && h.square !== m.from)) tags.add('threats');
  if (oppHang.length && !m.captured) tags.add('material');
  if (m.captured) tags.add('material');
  if (givesMate) tags.add('mate');
  const ph = phase(game);
  if (ph > 0.6) tags.add('endgame');
  if (game.history().length < 20 && ph < 0.35) tags.add('development');
  if (m.flags.includes('k') || m.flags.includes('q') || m.piece === 'k') tags.add('kingSafety');
  return [...tags];
}

// What a beginner "sees": immediate material + the principles it has learned so far.
function naiveScore(game, m, st, ply) {
  const c = st.concepts;
  let s = 0;
  if (m.captured) s += VAL[m.captured] * (0.6 + 0.4 * c.material);
  if (m.promotion) s += VAL[m.promotion] - 100;
  if (m.san.includes('+')) s += 25;
  if (m.san.includes('#')) s += 3000 * c.mate + 200;
  const opening = ply < 20;
  if (opening) {
    const back = m.color === 'w' ? '1' : '8';
    if ((m.piece === 'n' || m.piece === 'b') && m.from[1] === back) s += 60 * c.development;
    if (m.piece === 'p' && 'de'.includes(m.from[0]) && ply < 8) s += 50 * c.development;
    if (m.piece === 'q' && ply < 10) s += 30 * (1 - c.development) - 30 * c.development; // beginners love the queen
    if (m.flags.includes('k') || m.flags.includes('q')) s += 120 * c.kingSafety;
    if (m.piece === 'k' && !m.flags.includes('k') && !m.flags.includes('q')) s -= 80 * c.kingSafety;
  }
  if (phase(game) > 0.6 && m.piece === 'k') {
    const f = 'abcdefgh'.indexOf(m.to[0]), r = +m.to[1];
    s += (3.5 - Math.abs(3.5 - f) + 3.5 - Math.abs(4.5 - r)) * 10 * c.endgame;
  }
  if (m.piece === 'p' && phase(game) > 0.6) s += (m.color === 'w' ? +m.to[1] : 9 - +m.to[1]) * 6 * c.endgame;
  return s + random() * 30; // beginners have no strong preference among quiet moves
}

export class PupilPlayer {
  constructor(state, engine) {
    this.st = state;
    this.engine = engine;
    this.record = []; // pupil moves this game: { ply, fen, uci, tags }
  }

  get skill() { return skillOf(this.st); }

  async chooseMove(game) {
    const st = this.st;
    const legal = game.moves({ verbose: true });
    if (!legal.length) return null;
    const fen = game.fen();
    const key = posKey(fen);
    const ply = game.history().length;
    const skill = this.skill;

    // 1) memory of this exact position
    const mem = st.openings[key];
    const bad = st.mistakes[key] || {};
    if (mem && ply < 24) {
      const opts = Object.entries(mem).filter(([u, v]) => v.s / v.n > -0.2 && !bad[u] && legal.some((m) => uciOf(m) === u));
      const n = opts.reduce((a, [, v]) => a + v.n, 0);
      if (opts.length && random() < Math.min(0.9, n / (n + 2))) {
        const u = weightedPick(opts.map((o) => o[0]), opts.map(([, v]) => Math.max(0.1, v.n * (1 + v.s / v.n))));
        const m = legal.find((x) => uciOf(x) === u);
        this.record.push({ ply, fen, uci: u, tags: moveTags(game, m), memory: true });
        return { uci: u, thinkMs: 900 + random() * 1500, memory: true };
      }
    }

    // 2) perceive every move
    const depth = clamp(1 + Math.round(skill * 12), 1, 13);
    const lines = await this.engine.analyse(fen, { depth, multipv: Math.min(legal.length, 80) });
    const by = new Map(lines.map((l) => [l.move, l.score]));
    const best = lines.length ? lines[0].score : 0;
    const worst = lines.length ? lines[lines.length - 1].score : 0;
    const mateAround = Math.abs(best) > MATE - 2000;

    const cands = legal.map((m) => {
      const u = uciOf(m);
      const e = (by.has(u) ? by.get(u) : worst - 100) - best; // <= 0
      const tags = moveTags(game, m);
      if (mateAround) tags.push('mate');
      if (e < -150 && !tags.includes('hanging') && !tags.includes('threats') && !tags.includes('material')) tags.push('tactics');
      const vision = tags.length ? Math.min(...tags.map((t) => st.concepts[t] ?? skill)) : skill;
      const v = clamp(0.15 + 0.85 * vision, 0, 1); // always some sense of the truth
      return { m, u, e: clamp(e, -1500, 0), n: naiveScore(game, m, st, ply), tags, v };
    });
    const nMax = Math.max(...cands.map((c) => c.n));
    const T = 15 + 320 * Math.pow(1 - skill, 1.5);
    const ws = cands.map((c) => {
      let w = Math.exp((c.v * c.e + (1 - c.v) * (c.n - nMax)) / T);
      if (bad[c.u]) w *= 0.05; // "I remember: last time this was a disaster"
      return w;
    });
    const pick = weightedPick(cands, ws);
    this.record.push({ ply, fen, uci: pick.u, tags: pick.tags });
    const close = cands.filter((c) => c.e > -40).length;
    return { uci: pick.u, thinkMs: 800 + Math.min(close, 6) * 500 + random() * 2000 * (0.4 + skill) };
  }
}

// ---------------------------------------------------------------------------
// Learning after the game.
// game: finished Chess instance; pupilColor 'w'|'b'; result '1-0' | '0-1' | '1/2-1/2'
// analyse: async (fen) => score (cp, side to move view) at a fixed depth
export async function learnFromGame(st, { history, pupilColor, result, record, analyse, onProgress }) {
  const lr = 0.06;
  const before = { elo: eloOf(st), concepts: { ...st.concepts } };
  const lessons = [];
  const scores = [];
  const fens = history.map((h) => h.before);
  fens.push(history.length ? history[history.length - 1].after : null);
  for (let i = 0; i < fens.length; i++) {
    if (!fens[i]) break;
    scores.push(await analyse(fens[i]));
    onProgress?.(i / fens.length);
  }
  const recByPly = new Map(record.map((r) => [r.ply, r]));
  // Raw learning signals are accumulated per concept, then applied once with
  // diminishing returns: the more you know, the slower you improve.
  const raw = {};
  const bump = (c, amt) => { raw[c] = (raw[c] || 0) + amt; };
  let mistakesCount = 0, goodCount = 0, missedMate = false;

  for (let i = 0; i < history.length; i++) {
    const h = history[i];
    // loss of move i from mover's view: eval before - (-eval after)
    if (scores[i] == null || scores[i + 1] == null) continue;
    const loss = clamp(scores[i] - -scores[i + 1], -2000, 3000);
    if (h.color === pupilColor) {
      const rec = recByPly.get(i) || { tags: [] };
      const key = posKey(h.before);
      if (loss > 120) {
        mistakesCount++;
        const sev = clamp(loss / 500, 0.4, 2);
        let tags = rec.tags.length ? rec.tags : ['tactics'];
        if (scores[i] > MATE - 2000 && -scores[i + 1] < MATE - 2000) { tags = ['mate']; missedMate = true; }
        for (const t of new Set(tags)) bump(t, lr * sev);
        (st.mistakes[key] ||= {})[h.lan] = ((st.mistakes[key] || {})[h.lan] || 0) + 1;
        if (lessons.length < 4) lessons.push(lessonFor(tags, h, i, loss, pupilColor));
      } else if (loss < 30) {
        goodCount++;
        for (const t of rec.tags) bump(t, lr * 0.08);
      }
    } else if (loss < -150 && i > 0) {
      // the user punished the pupil's previous move → seeing it helps understanding tactics
      bump('tactics', lr * 0.15);
    }
  }

  // opening memory: imitate the winner's moves, both sides, first 16 plies
  const score = result === '1/2-1/2' ? 0 : (result === '1-0') === (pupilColor === 'w') ? 1 : -1;
  const learnedOpening = [];
  for (let i = 0; i < Math.min(history.length, 16); i++) {
    const h = history[i];
    const side = h.color === pupilColor ? score : -score;
    const key = posKey(h.before);
    const slot = ((st.openings[key] ||= {})[h.lan] ||= { n: 0, s: 0 });
    if (slot.n === 0 && h.color !== pupilColor && side > 0) learnedOpening.push(h.san);
    slot.n += 1;
    slot.s += side;
  }

  // general experience and phase exposure
  for (const c in st.concepts) bump(c, lr * 0.05);
  if (history.length > 50) bump('endgame', lr * 0.3);
  if (result !== '1/2-1/2' && score < 0 && history[history.length - 1]?.san.includes('#')) bump('kingSafety', lr * 0.5), bump('mate', lr * 0.4);

  const cap = 0.03 * (st.learnRate || 1);
  for (const c in raw) {
    const m = st.concepts[c] || 0;
    st.concepts[c] = clamp(m + Math.min(raw[c] * (1 - m), cap * Math.pow(1 - m, 1.5)), 0, 0.995);
  }

  // cap by user's chosen maximum strength
  for (let k = 0; k < 2000 && eloOf(st) > Math.max(300, st.maxElo); k++) for (const c in st.concepts) st.concepts[c] *= 0.995;

  st.games++;
  if (score > 0) st.wins++; else if (score < 0) st.losses++; else st.draws++;
  const after = eloOf(st);
  st.progress.push({ t: Date.now(), elo: after, result: score });

  const lines = [];
  if (missedMate) lines.push('C\'era uno scacco matto per me e non l\'ho visto. La prossima volta guarderò prima gli scacchi!');
  lines.push(...lessons.filter((l) => !(missedMate && l.startsWith('C\'era'))));
  if (learnedOpening.length) lines.push(`Ho notato come hai giocato l'apertura (${learnedOpening.slice(0, 3).join(', ')}): proverò anch'io quelle idee.`);
  if (!mistakesCount && goodCount > 5) lines.push('Partita pulita: non ho fatto grossi errori. Sento di capire meglio il gioco.');
  if (score > 0) lines.push('Ho vinto! Ma so che anch\'io ho sbagliato qualcosa: continuo a studiare.');
  if (score < 0 && mistakesCount <= 1) lines.push('Ho perso, ma ho resistito bene. Ci sono vicino.');
  const gained = after - before.elo;
  lines.push(`Ora penso di giocare a circa ${after} punti${gained > 0 ? ` (+${gained})` : ''}.`);
  const entry = { t: Date.now(), game: st.games, result: score, text: lines, eloBefore: before.elo, eloAfter: after };
  st.diary.unshift(entry);
  if (st.diary.length > 300) st.diary.length = 300;
  pruneMemory(st);
  return entry;
}

function lessonFor(tags, h, i, loss, color) {
  const n = Math.floor(i / 2) + 1;
  // name the piece that was actually left hanging (most valuable), not just the moved one
  let hp = h.piece;
  try {
    const g = new Chess(h.after);
    const hang = hangingPieces(g, color).sort((a, b) => b.value - a.value);
    if (hang.length) hp = hang[0].type;
  } catch {}
  const pc = PIECE_IT[hp], art = ART_IT[hp];
  if (tags.includes('mate')) return `Alla mossa ${n} c'era uno scacco matto in vista e non me ne sono accorto.`;
  if (tags.includes('hanging')) return `Alla mossa ${n} (${h.san}) ho lasciato ${art} ${pc} senza difesa. Devo controllare se i pezzi sono protetti prima di muovere.`;
  if (tags.includes('threats')) return `Alla mossa ${n} un mio pezzo era sotto attacco e non l'ho messo al sicuro.`;
  if (tags.includes('material') && !h.captured) return `Alla mossa ${n} potevo prendere materiale gratis e non l'ho visto.`;
  if (tags.includes('material')) return `Alla mossa ${n} ho catturato con ${h.san}, ma era una trappola: non tutto quello che si può prendere va preso.`;
  if (tags.includes('endgame')) return `Nel finale (mossa ${n}) ho sbagliato piano: devo attivare il re e spingere i pedoni.`;
  if (tags.includes('development')) return `In apertura (mossa ${n}) ho perso tempo: devo sviluppare i pezzi e arroccare.`;
  if (tags.includes('kingSafety')) return `Alla mossa ${n} ho esposto il mio re.`;
  return `Alla mossa ${n} (${h.san}) mi hai sorpreso con una combinazione: devo calcolare più a fondo (${Math.round(loss / 100)} pedoni persi).`;
}

function pruneMemory(st) {
  const keys = Object.keys(st.openings);
  if (keys.length > 6000) for (const k of keys.slice(0, keys.length - 6000)) delete st.openings[k];
  const mk = Object.keys(st.mistakes);
  if (mk.length > 6000) for (const k of mk.slice(0, mk.length - 6000)) delete st.mistakes[k];
}
