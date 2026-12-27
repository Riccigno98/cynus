// Node test-suite: node tests/run.mjs [--sim]
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Chess, detectMove, rotate180, placementOf, uciOf, isValidPlacement, expand, compress } from '../js/chessutil.js';
import { compiledLines, openingName, bookMove } from '../js/book.js';
import { Engine } from '../js/engine.js';
import { humanMove, paramsForElo } from '../js/human.js';
import { PupilPlayer, newPupil, learnFromGame, eloOf } from '../js/pupil.js';
import { parseRobotLine } from '../js/cynus.js';
import { setRng, mulberry32, random } from '../js/util.js';
import { planArrangement, START_PLACEMENT } from '../js/arrange.js';
import { consensus, applyPatches, misreadCandidates } from '../js/vision.js';
import { winPct, moveAccuracy, makeAnalyser, analysePlayer } from '../js/analysis.js';
// minimal localStorage for store.js (profiles/settings/rating live there)
globalThis.localStorage = { _m: new Map(), getItem(k) { return this._m.has(k) ? this._m.get(k) : null; }, setItem(k, v) { this._m.set(k, String(v)); }, removeItem(k) { this._m.delete(k); } };
const store = await import('../js/store.js');

const here = path.dirname(fileURLToPath(import.meta.url));
let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log('  ✓', name); } catch (e) { failures++; console.log('  ✗', name, '\n   ', e.stack || e); }
}

function nodeEngine() {
  const p = spawn(process.execPath, [path.join(here, '../js/vendor/stockfish/sf.js')], { stdio: 'pipe' });
  let cb = () => {}, buf = '';
  p.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) cb(l); }
  });
  return new Engine({ post: (s) => p.stdin.write(s + '\n'), onLine: (fn) => (cb = fn), terminate: () => p.kill() });
}

setRng(mulberry32(12345));
console.log('chessutil');
await test('expand/compress roundtrip', () => {
  const p = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R';
  assert.equal(compress(expand(p)), p);
  assert.equal(rotate180(rotate180(p)), p);
  assert.ok(isValidPlacement(p));
  assert.ok(!isValidPlacement('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP'));
});
await test('detectMove normal / castle / en-passant / promotion', () => {
  const g = new Chess();
  let r = detectMove(g, 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR');
  assert.equal(r.status, 'ok'); assert.equal(uciOf(r.move), 'e2e4');
  assert.equal(detectMove(g, placementOf(g.fen())).status, 'nochange');
  g.load('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  g.move('O-O'); const castled = placementOf(g.fen()); g.undo();
  r = detectMove(g, castled); assert.equal(uciOf(r.move), 'e1g1');
  g.load('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1');
  g.move('exd6'); const ep = placementOf(g.fen()); g.undo();
  r = detectMove(g, ep); assert.equal(uciOf(r.move), 'e5d6'); assert.ok(r.move.flags.includes('e'));
  g.load('4k3/1P6/8/8/8/8/8/4K3 w - - 0 1');
  r = detectMove(g, '1N2k3/8/8/8/8/8/8/4K3'); assert.equal(uciOf(r.move), 'b7b8n');
  r = detectMove(g, '1Q2k3/8/8/8/8/8/8/4K3'); assert.equal(uciOf(r.move), 'b7b8q');
});
await test('detectMove mismatch gives suggestions', () => {
  const g = new Chess();
  const r = detectMove(g, 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBN1'); // e4 + missing rook
  assert.equal(r.status, 'mismatch');
  assert.equal(uciOf(r.suggestions[0].move), 'e2e4');
});
await test('robot line parser', () => {
  assert.deepEqual(parseRobotLine('fen: rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR'), { type: 'fen', placement: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR' });
  assert.equal(parseRobotLine('get move').type, 'getmove');
  assert.equal(parseRobotLine('new game').type, 'newgame');
  assert.deepEqual(parseRobotLine('battery: 7.8V+'), { type: 'battery', volts: 7.8, charging: true, percent: 40 });
  assert.equal(parseRobotLine('robot is moving').status, 'moving');
  assert.equal(parseRobotLine('serial 14d099f4901abd2d').serial, '14d099f4901abd2d');
  assert.equal(parseRobotLine('App version: V1.3.3').version, 'V1.3.3');
  assert.equal(parseRobotLine('promotions: ----').type, 'promotions');
});

console.log('arrange');
await test('planner restores start position from 300 random scrambles, never onto occupied squares', () => {
  let maxMoves = 0, total = 0;
  for (let t = 0; t < 300; t++) {
    const pieces = expand(START_PLACEMENT).filter((x) => x !== '.');
    const arr = Array(64).fill('.');
    const idx = [...Array(64).keys()].sort(() => random() - 0.5);
    pieces.forEach((p, i) => (arr[idx[i]] = p));
    const plan = planArrangement(compress(arr));
    assert.ok(plan.ok, 'plan ok');
    const sim = arr.slice();
    const at = (sq) => (8 - +sq[1]) * 8 + 'abcdefgh'.indexOf(sq[0]);
    for (const m of plan.moves) {
      assert.equal(sim[at(m.from)], m.piece, 'piece at from');
      assert.equal(sim[at(m.to)], '.', 'target empty');
      sim[at(m.to)] = m.piece; sim[at(m.from)] = '.';
    }
    assert.equal(compress(sim), START_PLACEMENT);
    maxMoves = Math.max(maxMoves, plan.moves.length); total += plan.moves.length;
  }
  console.log(`     moves: avg ${(total / 300).toFixed(1)}, max ${maxMoves}`);
  assert.ok(maxMoves <= 48);
});
await test('planner: already correct → 0 moves; missing pieces reported', () => {
  assert.equal(planArrangement(START_PLACEMENT).moves.length, 0);
  const r = planArrangement('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN1');
  assert.ok(!r.ok); assert.equal(r.missing.R, 1);
  const r2 = planArrangement('rnbqkbnr/pppppppp/8/8/3Q4/8/PPPPPPPP/RNBQKBNR');
  assert.equal(r2.extra.Q, 1);
});

console.log('book');
await test('all book lines are legal', () => {
  const l = compiledLines();
  assert.ok(l.length > 30);
});
await test('opening names', () => {
  const g = new Chess();
  for (const s of 'e4 e5 Nf3 Nc6 Bb5'.split(' ')) g.move(s);
  assert.equal(openingName(g.history({ verbose: true }).map(uciOf)), 'Spagnola');
  const b = bookMove(['e2e4'], { maxPly: 10 });
  assert.ok(b && typeof b.move === 'string');
});

const engine = nodeEngine();
await engine.ready;
console.log('engine');
await test('multipv analysis', async () => {
  const lines = await engine.analyse(new Chess().fen(), { depth: 6, multipv: 20 });
  assert.equal(lines.length, 20);
  assert.ok(lines[0].score >= lines[19].score);
});
await test('mate score', async () => {
  const lines = await engine.analyse('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', { depth: 6, multipv: 1 });
  assert.equal(lines[0].move, 'a1a8'); assert.ok(lines[0].score > 29000);
});

async function playGame(white, black, maxPlies = 220) {
  const g = new Chess();
  while (!g.isGameOver() && g.history().length < maxPlies) {
    const side = g.turn() === 'w' ? white : black;
    const r = await side(g);
    g.move({ from: r.uci.slice(0, 2), to: r.uci.slice(2, 4), promotion: r.uci[4] });
  }
  if (g.isCheckmate()) return g.turn() === 'w' ? -1 : 1;
  return 0;
}
const humanSide = (elo) => (g) => humanMove(g, engine, { ...paramsForElo(elo), speed: 0 });

console.log('human model');
await test('human move is legal and fast-path works', async () => {
  const g = new Chess();
  for (let i = 0; i < 10; i++) {
    const r = await humanMove(g, engine, paramsForElo(800));
    assert.ok(g.move({ from: r.uci.slice(0, 2), to: r.uci.slice(2, 4), promotion: r.uci[4] }));
  }
});
await test('2000 finds mate in one almost always, 400 often blunders', async () => {
  const fen = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
  let strong = 0, weak = 0;
  for (let i = 0; i < 20; i++) {
    if ((await humanMove(new Chess(fen), engine, paramsForElo(2000))).uci === 'a1a8') strong++;
    if ((await humanMove(new Chess(fen), engine, paramsForElo(400))).uci === 'a1a8') weak++;
  }
  console.log(`     mate-in-1 found: 2000→${strong}/20, 400→${weak}/20`);
  assert.ok(strong >= 18); assert.ok(weak < strong);
});

console.log('pupil');
await test('pupil plays and learns', async () => {
  const st = newPupil('Test');
  const e0 = eloOf(st);
  const pupil = new PupilPlayer(st, engine);
  const g = new Chess();
  while (!g.isGameOver() && g.history().length < 160) {
    const r = g.turn() === 'w' ? await pupil.chooseMove(g) : await humanMove(g, engine, { ...paramsForElo(900), speed: 0 });
    g.move({ from: r.uci.slice(0, 2), to: r.uci.slice(2, 4), promotion: r.uci[4] });
  }
  const result = g.isCheckmate() ? (g.turn() === 'w' ? '0-1' : '1-0') : '1/2-1/2';
  const entry = await learnFromGame(st, {
    history: g.history({ verbose: true }), pupilColor: 'w', result, record: pupil.record,
    analyse: async (fen) => { const c = new Chess(fen); if (c.isCheckmate()) return -30000; if (c.isGameOver()) return 0; return (await engine.analyse(fen, { depth: 8 }))[0].score; },
  });
  console.log('     diary:', entry.text.join(' | '));
  assert.ok(eloOf(st) > e0, 'elo should grow');
  assert.equal(st.games, 1);
});

console.log('vision');
await test('consensus: a piece seen once keeps the square occupied', () => {
  const a = START_PLACEMENT;
  const b = START_PLACEMENT.replace('rnbqkbnr', 'r1bqkbnr'); // b8 knight not seen
  const r = consensus([b, b, a]);
  assert.equal(r.placement, START_PLACEMENT);
  assert.deepEqual(r.uncertain, ['b8']);
  const c = START_PLACEMENT.replace('rnbqkbnr', 'rbbqkbnr'); // b8 read as bishop in one scan
  assert.equal(consensus([c, a, a]).placement, START_PLACEMENT);
});
await test('patches: applied only while the board there is unchanged', () => {
  const blind = START_PLACEMENT.replace('rnbqkbnr', 'r1bqkbnr');
  const patches = { b8: { real: 'n', readAs: '.' } };
  assert.equal(applyPatches(blind, patches, START_PLACEMENT), START_PLACEMENT);
  // knight left b8 (expected empty there now): patch must not invent a piece
  const after = START_PLACEMENT.replace('rnbqkbnr', 'r1bqkbnr');
  assert.equal(applyPatches(blind, patches, after), blind);
  // camera now reads something else: trust the camera
  const other = START_PLACEMENT.replace('rnbqkbnr', 'rpbqkbnr');
  assert.equal(applyPatches(other, patches, START_PLACEMENT), other);
});
await test('misread candidates: invisible b8 knight and knight read as bishop', () => {
  const counts = {}; for (const x of expand(START_PLACEMENT)) if (x !== '.') counts[x] = (counts[x] || 0) + 1;
  const blind = START_PLACEMENT.replace('rnbqkbnr', 'r1bqkbnr');
  const r1 = misreadCandidates(blind, counts, [], START_PLACEMENT);
  assert.deepEqual(r1.missing, ['n']);
  assert.equal(r1.candidates[0].sq, 'b8');
  assert.equal(r1.candidates[0].likely, 'n');
  const asB = START_PLACEMENT.replace('rnbqkbnr', 'rbbqkbnr');
  const r2 = misreadCandidates(asB, counts, ['b8']);
  assert.equal(r2.candidates[0].sq, 'b8');
  assert.equal(r2.candidates[0].likely, 'n');
});

console.log('rating & analysis');
await test('Glicko rating: fast at first, stable later, symmetric', () => {
  const s = { userElo: 1000, rd: 350, userGames: 0 };
  const d1 = store.rateGame(s, 1000, 1);
  assert.ok(d1 > 100 && d1 < 250, 'first win moves a lot: ' + d1);
  for (let i = 0; i < 30; i++) store.rateGame(s, s.userElo, i % 2);
  const before = s.userElo;
  const d2 = store.rateGame(s, s.userElo, 1);
  assert.ok(d2 > 3 && d2 < 40, 'later win moves little: ' + d2);
  assert.ok(s.rd < 120 && s.rd >= 50, 'rd shrinks: ' + s.rd);
  assert.equal(s.userElo, before + d2);
  const t = { userElo: 1200, rd: 100, userGames: 20 };
  const up = store.rateGame({ ...t }, 1200, 1), down = store.rateGame({ ...t }, 1200, 0);
  assert.equal(up, -down);
  assert.equal(store.rateGame({ ...t }, 1200, 0.5), 0);
  assert.ok(store.rateGame({ ...t }, 1800, 0) > -5, 'losing to a much stronger player costs little');
});
await test('profiles: separate settings, rename, delete', async () => {
  const a = store.createProfile('Marta', 1100), b = store.createProfile('Luca', 500);
  store.setActiveProfile(a); assert.equal(store.settings().userElo, 1100);
  store.setActiveProfile(b); assert.equal(store.settings().userElo, 500); assert.equal(store.settings().playerName, 'Luca');
  store.renameProfile(b, 'Luca B'); assert.equal(store.settings().playerName, 'Luca B'); assert.equal(store.activeProfile().name, 'Luca B');
  assert.equal(store.settingsOf(a).playerName, 'Marta');
});
await test('accuracy: formula sane, real game analysed', async () => {
  assert.equal(Math.round(winPct(0)), 50);
  assert.ok(winPct(500) > 85 && winPct(-500) < 15);
  assert.ok(moveAccuracy(60, 60) > 99);
  assert.ok(moveAccuracy(80, 20) < 30);
  const g = new Chess();
  for (const m of ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#']) g.move(m);
  const an = makeAnalyser(engine, 8);
  const black = await analysePlayer(g.history({ verbose: true }), 'b', an);
  const white = await analysePlayer(g.history({ verbose: true }), 'w', an);
  assert.ok(black.blunders >= 1, 'Nf6 is a blunder');
  assert.ok(white.accuracy > black.accuracy, `white ${white.accuracy} > black ${black.accuracy}`);
});

if (process.argv.includes('--sim')) {
  console.log('simulations (slow)');
  const pairs = [[400, 1000], [1000, 1600], [1600, 2200]];
  for (const [a, b] of pairs) {
    let score = 0; const n = +(process.env.N || 8);
    for (let i = 0; i < n; i++) {
      const r = i % 2 ? -(await playGame(humanSide(b), humanSide(a))) : await playGame(humanSide(a), humanSide(b));
      score += r === 1 ? 1 : r === 0 ? 0.5 : 0;
    }
    console.log(`     ${a} vs ${b}: ${score}/${n} for ${a}`);
  }
}

engine.t.terminate();
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
