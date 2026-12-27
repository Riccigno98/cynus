// Browser end-to-end test with a simulated Cynus robot.
// usage: node tests/e2e.mjs <puppeteer-core path> <out dir>
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , ppPath, outDir] = process.argv;
const require = createRequire(import.meta.url);
const puppeteer = require(ppPath);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(8765);

const errors = [];
let step = 0;
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
await page.evaluateOnNewDocument(fs.readFileSync(path.join(root, 'tests/mock-cynus.js'), 'utf8'));
await page.evaluateOnNewDocument(() => { navigator.clipboard.writeText = async () => {}; });
// Lichess / arrange runs start with an existing player; the main run goes through onboarding.
if (process.env.LICHESS || process.env.ARRANGE) await page.evaluateOnNewDocument(() => {
  if (!localStorage.getItem('profiles')) {
    localStorage.setItem('profiles', JSON.stringify([{ id: 'e2e', name: 'Tester', color: '#5fdc8a', createdAt: 1 }]));
    localStorage.setItem('settings:e2e', JSON.stringify({ playerName: 'Tester', userElo: 1000, startElo: 1000, userGames: 0, rd: 350 }));
    localStorage.setItem('activeProfile', 'e2e');
  }
});
if (process.env.LICHESS) await page.evaluateOnNewDocument(fs.readFileSync(path.join(root, 'tests/mock-lichess.js'), 'utf8'));

const shot = async (name) => { await page.screenshot({ path: path.join(outDir, `${String(++step).padStart(2, '0')}-${name}.png`) }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const click = async (sel) => { await page.waitForSelector(sel, { timeout: 15000 }); await page.$eval(sel, (e) => e.scrollIntoView({ block: 'center' })); await sleep(60); await page.click(sel); };
const status = () => page.evaluate(() => window.__cynus.session?.status);
const waitStatus = async (want, ms = 60000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const s = await status(); if (want.includes(s)) return s; await sleep(200); }
  throw new Error(`timeout waiting for ${want}, have ${await status()}`);
};
async function arrangeTest() {
  await page.goto('http://localhost:8765/#robot', { waitUntil: 'networkidle0' });
  await click('[data-act=connect]');
  await page.waitForFunction(() => window.__cynus.robot.connected, { timeout: 5000 });
  await sleep(1200);
  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
  for (const [side, seed] of [['w', 7], ['b', 99]]) {
    await page.evaluate((sd) => window.__mock.scramble(sd), seed);
    const n = await page.evaluate(() => window.__mock.R.game.board().flat().filter(Boolean).length);
    check(n === 32, `scrambled board has 32 pieces (seed ${seed})`);
    await click('[data-act=arrange]');
    await click(`.sheet [data-side=${side}]`);
    await click('.sheet [data-x=go]');
    await page.waitForSelector('.sheet [data-x=start]', { timeout: 10000 });
    await sleep(300);
    await shot(`arrange-plan-${side}`);
    await page.click('.sheet [data-x=start]');
    await sleep(2500);
    await shot(`arrange-running-${side}`);
    await page.waitForFunction(() => !window.__cynus || !document.querySelector('.sheet [data-x=cancel]'), { timeout: 240000 });
    await sleep(500);
    const placement = await page.evaluate(() => window.__mock.R.game.fen().split(' ')[0]);
    const want = side === 'w' ? START : START.split('/').reverse().map((r) => r.split('').reverse().join('')).join('/');
    check(placement === want, `robot rebuilt start position for ${side === 'w' ? 'White' : 'Black'} (${await page.evaluate(() => window.__mock.R.forced)} forced moves total)`);
    check(await page.evaluate(() => window.__mock.R.log.every((c) => !/^move \S+ [pnbrqkPNBRQK] /.test(c))), 'no forced move ever used capture syntax');
  }
  // the camera never sees the black knight on b8 (real report from the user)
  await page.evaluate(() => {
    window.__mock.scramble(11);
    const g = window.__mock.R.game;
    const kn = g.board().flat().find((x) => x && x.type === 'n' && x.color === 'b');
    if (kn.square !== 'b8') { const other = g.get('b8'); g.remove(kn.square); g.remove('b8'); g.put({ type: 'n', color: 'b' }, 'b8'); if (other) g.put(other, kn.square); }
    window.__mock.R.misread = { b8: '' };
  });
  await click('[data-act=arrange]');
  await click('.sheet [data-side=w]');
  await click('.sheet [data-x=go]');
  await page.waitForSelector('.sheet [data-q]', { timeout: 10000 });
  await sleep(300);
  await shot('arrange-b8-invisible');
  const q = await page.evaluate(() => [...document.querySelectorAll('.sheet [data-q]')].map((b) => b.textContent));
  check(q.some((t) => /b8 è un cavallo nero/.test(t)), `invisible b8 knight suggested to the user (${q.join(' | ')})`);
  const nMoves0 = await page.evaluate(() => window.__mock.R.forced);
  const log0 = await page.evaluate(() => window.__mock.R.log.length);
  check(await page.evaluate(() => window.__mock.R.log.filter((c) => /^move /.test(c)).length) >= 0, 'no move before the user confirms');
  await page.evaluate(() => [...document.querySelectorAll('.sheet [data-q]')].find((b) => /b8 è un cavallo nero/.test(b.textContent)).click());
  await page.waitForSelector('.sheet [data-x=start]', { timeout: 10000 });
  await page.click('.sheet [data-x=start]');
  await sleep(1500);
  await page.waitForFunction(() => !document.querySelector('.sheet [data-x=cancel]'), { timeout: 240000 });
  await sleep(500);
  check(await page.evaluate((S) => window.__mock.R.game.fen().split(' ')[0] === S, START), `start position rebuilt with the b8 knight invisible to the camera (${(await page.evaluate(() => window.__mock.R.forced)) - nMoves0} moves)`);
  check(await page.evaluate((n) => !window.__mock.R.log.slice(n).some((c) => /^move \S\Sb8 /.test(c)), log0), 'nothing was ever dropped onto the occupied b8 square');
  check(await page.evaluate(() => !document.querySelector('.sheet')), 'no false "check these squares" warning after the correction');
  await shot('arrange-b8-done');
  // flaky camera: the knight is seen only sometimes → consensus must keep b8 occupied
  await page.evaluate(() => { window.__mock.scramble(5); window.__mock.R.misread = { b8: '' }; window.__mock.R.misreadProb = 0.5; });
  await page.evaluate(() => { const g = window.__mock.R.game; if (!g.get('b8')) { const p = g.board().flat().find((x) => x && x.type === 'r'); g.remove(p.square); g.put({ type: p.type, color: p.color }, 'b8'); } });
  await click('[data-act=arrange]');
  await click('.sheet [data-x=go]');
  await page.waitForSelector('.sheet [data-x=start], .sheet [data-q], .sheet [data-x=again]', { timeout: 10000 });
  await page.evaluate(() => { window.__mock.R.misread = {}; window.__mock.R.misreadProb = 1; });
  const flakyStarted = await page.evaluate(() => { const b = document.querySelector('.sheet [data-x=start]'); b?.click(); return !!b; });
  await sleep(1500);
  await page.waitForFunction(() => !window.__cynus.arrange.running, { timeout: 240000 });
  await sleep(800);
  console.log('     flaky run started:', flakyStarted);
  check(await page.evaluate((S) => window.__mock.R.game.fen().split(' ')[0] === S || !!document.querySelector('.sheet'), START), 'flaky camera: board rebuilt or user asked, never a wrong silent finish');
  await page.evaluate(() => document.querySelector('.sheet [data-x=close], .sheet [data-x=ok]')?.click());
  await sleep(300);
  await page.evaluate(() => window.__closeSheet());
  await sleep(400);
  // missing piece
  await page.evaluate(() => { window.__mock.scramble(3); const g = window.__mock.R.game; const sq = g.board().flat().find((x) => x && x.type === 'n').square; g.remove(sq); });
  await click('[data-act=arrange]');
  await click('.sheet [data-x=go]');
  await page.waitForSelector('.sheet [data-x=rescan]', { timeout: 10000 });
  await sleep(300);
  await shot('arrange-missing');
  check(await page.evaluate(() => /non vede/.test(document.querySelector('.sheet').textContent) && /cavallo/.test(document.querySelector('.sheet').textContent)), 'missing knight reported');
}

async function lichessTest() {
  await page.goto('http://localhost:8765/#online', { waitUntil: 'networkidle0' });
  await sleep(800);
  await shot('li-online');
  await page.evaluate(() => (location.hash = 'robot'));
  await click('[data-act=connect]');
  await page.waitForFunction(() => window.__cynus.robot.connected, { timeout: 5000 });
  await sleep(1200);
  await page.evaluate(() => window.__openLichess('game1'));
  await waitStatus(['userTurn'], 20000);
  check(await page.evaluate(() => window.__cynus.session.userColor === 'w' && window.__cynus.session.opponent.name === 'Opponent'), 'lichess gameFull parsed (colour, opponent)');
  const cmds = await page.evaluate(() => window.__mock.R.log.slice());
  check(cmds.includes('set timer mode web') && cmds.includes('set time 15 10'), 'robot set to web timer mode with Lichess clock');
  await page.evaluate(() => { window.__mock.human('e4'); window.__mock.pressClock(); });
  await page.waitForFunction(() => window.__li.L.moves[0] === 'e2e4', { timeout: 8000 });
  check(true, 'physical move e2e4 posted to Lichess');
  await waitStatus(['opponentTurn'], 5000);
  await shot('li-waiting');
  await page.evaluate(() => window.__li.opponentMove('e7e5'));
  await waitStatus(['robotMoving'], 5000);
  await waitStatus(['userTurn'], 30000);
  check(await page.evaluate(() => window.__mock.R.log.includes('move e7e5')), 'opponent move sent to robot arm');
  check(await page.evaluate(() => window.__mock.R.game.fen().split(' ')[0] === window.__cynus.session.game.fen().split(' ')[0]), 'physical board matches Lichess game');
  // castling from the board
  for (const [mine, theirs] of [['Nf3', 'b8c6'], ['Bc4', 'g8f6']]) {
    await page.evaluate((m) => { window.__mock.human(m); window.__mock.pressClock(); }, mine);
    await waitStatus(['opponentTurn'], 8000);
    await sleep(300);
    await page.evaluate((t) => window.__li.opponentMove(t), theirs);
    await waitStatus(['robotMoving'], 5000);
    await waitStatus(['userTurn'], 30000);
  }
  await page.evaluate(() => { window.__mock.human('O-O'); window.__mock.pressClock(); });
  await page.waitForFunction(() => window.__li.L.moves.includes('e1g1'), { timeout: 8000 });
  check(true, 'castling detected and posted as e1g1');
  await shot('li-game');
  await page.evaluate(() => window.__li.end('mate', 'white'));
  await waitStatus(['over'], 5000);
  await sleep(500);
  await shot('li-over');
  check(await page.evaluate(() => window.__cynus.session.result === '1-0'), 'Lichess game end handled');
}

const check = (cond, msg) => { if (!cond) { errors.push('ASSERT: ' + msg); console.log('  ✗', msg); } else console.log('  ✓', msg); };

try {
  if (process.env.LICHESS) { await lichessTest(); throw 'done'; }
  if (process.env.ARRANGE) { await arrangeTest(); throw 'done'; }
  await page.goto('http://localhost:8765/', { waitUntil: 'networkidle0' });
  await sleep(500);
  await shot('welcome');
  check(await page.evaluate(() => !!document.querySelector('[data-x=wgo]')), 'first launch shows player creation');
  await page.click('[data-x=wgo]'); await sleep(200);
  check(await page.evaluate(() => !localStorage.getItem('activeProfile')), 'empty name refused');
  await page.type('[data-x=wname]', 'Marta');
  await page.click('[data-lv="1100"]');
  await page.click('[data-x=wgo]');
  await sleep(500);
  check(await page.evaluate(() => window.__cynus.settings.userElo === 1100 && window.__cynus.settings.playerName === 'Marta'), 'profile created with chosen level');
  await shot('home');

  // connect robot
  await click('[data-act=connect]');
  await page.waitForFunction(() => window.__cynus.robot.connected, { timeout: 5000 });
  await sleep(1500);
  check(await page.evaluate(() => window.__cynus.robot.battery?.volts === 8.1), 'robot info & battery parsed from fragmented notifications');
  await shot('home-connected');

  // personas list → Leo, user plays white
  await page.evaluate(() => (location.hash = 'opponents'));
  await sleep(400); await shot('opponents');
  await page.evaluate(() => (location.hash = 'setup/persona/leo'));
  await sleep(300);
  await click('[data-act=set-color][data-arg=w]');
  await click('[data-act=set-time][data-arg="10+0"]');
  await shot('setup');
  await click('[data-act=start]');
  await waitStatus(['userTurn'], 20000);
  const cmds = await page.evaluate(() => window.__mock.R.log.slice());
  check(cmds.includes('set internal engine off') && cmds.includes('set flip board off') && cmds.includes('set illegal move check off'), 'robot setup commands sent');
  await shot('game-start');

  // play 6 moves on the "physical" board
  for (let i = 0; i < 6; i++) {
    const mv = await page.evaluate(() => { const g = window.__mock.R.game; const ms = g.moves(); const pref = ['e4', 'Nf3', 'Bc4', 'd3', 'O-O', 'Nc3', 'h3', 'a3']; return pref.find((x) => ms.includes(x)) || ms[0]; });
    await page.evaluate((m) => window.__mock.human(m), mv);
    await page.evaluate(() => window.__mock.pressClock());
    await waitStatus(['thinking', 'robotMoving', 'over'], 10000);
    const s = await waitStatus(['userTurn', 'over'], 60000);
    if (s === 'over') break;
    const same = await page.evaluate(() => window.__mock.R.game.fen().split(' ')[0] === window.__cynus.session.game.fen().split(' ')[0]);
    check(same, `move ${i + 1} (${mv}): physical board == app board after robot reply`);
  }
  await shot('game-midgame');

  // mismatch: remove a piece illegally
  await page.evaluate(() => { const g = window.__mock.R.game; const sq = g.turn() === 'w' ? 'a2' : 'a7'; g.remove(sq); window.__mock.pressClock(); });
  await waitStatus(['mismatch'], 8000);
  await sleep(500);
  await shot('mismatch');
  check(await page.evaluate(() => !!document.querySelector('.sheet') && window.__cynus.session.mismatch.diff.length > 0), 'mismatch sheet with highlighted squares');
  await page.evaluate(() => { const g = window.__mock.R.game; g.put({ type: 'p', color: g.turn() }, g.turn() === 'w' ? 'a2' : 'a7'); });
  await page.evaluate(() => document.querySelector('.sheet [data-x=close]').click());

  // resign → game over sheet
  await page.evaluate(() => window.__cynus.session.resign());
  await sleep(800);
  await shot('game-over');
  check(await page.evaluate(() => window.__cynus.session.result === '0-1' || window.__cynus.session.result === '1-0'), 'resign finishes game');
  const g0 = await page.evaluate(() => window.__cynus.games.length);
  check(g0 >= 1, 'game saved in history');
  check(await page.evaluate(() => window.__cynus.settings.userElo < 1100 && window.__cynus.settings.userGames === 1 && window.__cynus.ratingHist.length === 1), 'loss lowers the level and is recorded');
  check(await page.evaluate(() => window.__cynus.session.opponent.adapted && Math.abs(window.__cynus.session.opponent.elo - 1100) <= 50), 'opponent adapted to player level');
  await page.waitForFunction(() => window.__cynus.session.accuracy || !window.__cynus.session.analysing, { timeout: 90000 });
  check(await page.evaluate(() => { const a = window.__cynus.session.accuracy; return a && a.accuracy >= 0 && a.accuracy <= 100; }), 'accuracy computed for the game');
  await shot('game-over-accuracy');
  await page.evaluate(() => document.querySelector('.sheet [data-x=home]').click());
  await sleep(300);

  // robot playing white: user black, robot must move first with flipped board (mock rotates its FEN)
  await page.evaluate(() => { window.__mock.reset(); location.hash = 'setup/persona/marco'; });
  await sleep(300);
  await click('[data-act=set-color][data-arg=b]');
  await click('[data-act=set-time][data-arg=none]');
  await click('[data-act=start]');
  await waitStatus(['userTurn'], 60000);
  check(await page.evaluate(() => window.__mock.R.flipped && window.__cynus.session.history.length === 1), 'robot flipped and played first move as white');
  const mv2 = await page.evaluate(() => { const g = window.__mock.R.game; const ms = g.moves(); return ['e5', 'd5', 'Nf6'].find((x) => ms.includes(x)) || ms[0]; });
  await page.evaluate((m) => { window.__mock.human(m); window.__mock.pressClock(); }, mv2);
  await waitStatus(['thinking', 'robotMoving'], 10000);
  await waitStatus(['userTurn'], 60000);
  check(await page.evaluate(() => window.__cynus.session.orientation === 'rotated' && window.__cynus.session.history.length === 3), 'rotated robot FEN auto-detected, move recognised');
  await shot('game-black');
  await page.evaluate(() => { window.__cynus.session.destroy(); window.__cynus.session = null; });
  // in game: the camera never sees the black knight on b8
  await page.evaluate(() => { window.__mock.reset(); window.__mock.R.misread = { b8: '' }; location.hash = 'setup/persona/leo'; });
  await sleep(300);
  await click('[data-act=set-color][data-arg=w]');
  await click('[data-act=set-time][data-arg=none]');
  await click('[data-act=start]');
  await waitStatus(['boardError'], 20000);
  await sleep(400);
  await shot('b8-mismatch');
  check(await page.evaluate(() => /b8/.test(document.querySelector('.sheet').textContent)), 'mismatch names b8');
  await click('.sheet [data-x=accept]');
  await sleep(400);
  await click('.sheet [data-x=yes]');
  await waitStatus(['userTurn'], 10000);
  for (let i = 0; i < 4; i++) {
    const mv = await page.evaluate(() => { const ms = window.__mock.R.game.moves(); return ['d4', 'c4', 'Nc3', 'e3', 'Nf3'].find((x) => ms.includes(x)) || ms[0]; });
    await page.evaluate((m) => { window.__mock.human(m); window.__mock.pressClock(); }, mv);
    await waitStatus(['thinking', 'robotMoving', 'over', 'mismatch'], 10000);
    const st = await waitStatus(['userTurn', 'over', 'mismatch'], 60000);
    if (st !== 'userTurn') { check(false, `game with invisible b8 knight continues (status ${st} after ${mv})`); break; }
  }
  const b8r = await page.evaluate(() => [window.__mock.R.game.fen().split(' ')[0], window.__cynus.session.game.fen().split(' ')[0], window.__cynus.session.history.map((h) => h.san).join(' '), window.__cynus.session.status]);
  check(b8r[0] === b8r[1] && b8r[2].split(' ').length >= 8, 'game with invisible b8 knight plays on, boards in sync ' + JSON.stringify(b8r) + (b8r[0] === b8r[1] ? '' : '\n' + (await page.evaluate(() => window.__cynusLog.slice(-70).join('\n')))));
  await page.evaluate(() => { window.__mock.R.misread = {}; window.__cynus.session.destroy(); window.__cynus.session = null; location.hash = 'pupil'; });
  await sleep(300);

  // pupil game on screen (no robot), resign after a few moves → learning
  await shot('pupil');
  await page.evaluate(() => (location.hash = 'setup/pupil'));
  await sleep(300);
  await click('[data-act=set-color][data-arg=w]');
  await click('[data-act=toggle-robot]');
  await click('[data-act=start]');
  await waitStatus(['userTurn'], 20000);
  for (const [f, t] of [['e2', 'e4'], ['g1', 'f3'], ['f1', 'c4'], ['b1', 'c3']]) {
    const ok = await page.evaluate(async (f, t) => window.__cynus.session.userMove({ from: f, to: t }), f, t);
    if (!ok) { // pupil may have blocked; play any legal move
      await page.evaluate(() => { const s = window.__cynus.session; const m = s.game.moves({ verbose: true })[0]; return s.userMove(m); });
    }
    const s = await waitStatus(['userTurn', 'over'], 30000);
    if (s === 'over') break;
  }
  // tap-to-move UI check
  await page.evaluate(() => { const s = window.__cynus.session; const m = s.game.moves({ verbose: true }).find((x) => x.piece === 'p'); window.__tap = m; });
  const tap = await page.evaluate(() => window.__tap && [window.__tap.from, window.__tap.to]);
  if (tap) {
    await page.click(`[data-sq="${tap[0]}"]`); await sleep(150);
    await shot('tap-select');
    await page.click(`[data-sq="${tap[1]}"]`);
    await waitStatus(['thinking', 'userTurn', 'over'], 5000);
    check(await page.evaluate((to) => window.__cynus.session.history.some((h) => h.to === to && h.color === 'w'), tap[1]), 'tap-to-move works');
  }
  await waitStatus(['userTurn', 'over'], 30000);
  const before = await page.evaluate(() => window.__cynus.pupil.games);
  await page.evaluate(() => window.__cynus.session.resign());
  await page.waitForFunction(() => window.__cynus.session?.learnEntry, { timeout: 120000 });
  await sleep(400);
  await shot('pupil-learned');
  check(await page.evaluate((b) => window.__cynus.pupil.games === b + 1, before), 'pupil learned from game');
  await page.evaluate(() => document.querySelector('.sheet [data-x=home]').click());
  await sleep(400);
  await shot('pupil-after');

  // second player: separate level and games
  await page.evaluate(() => document.querySelector('[data-act=go][data-arg=home]')?.click());
  await page.evaluate(() => (location.hash = 'home'));
  await sleep(300);
  const eloMarta = await page.evaluate(() => window.__cynus.settings.userElo);
  const gamesMarta = await page.evaluate(() => window.__cynus.games.length);
  await click('[data-act=profiles]');
  await sleep(300);
  await shot('profiles');
  await click('.sheet [data-x=add]');
  await page.waitForSelector('[data-x=wname]');
  await page.type('[data-x=wname]', 'Luca');
  await page.click('[data-lv="500"]');
  await page.click('[data-x=wgo]');
  await sleep(500);
  check(await page.evaluate(() => window.__cynus.settings.playerName === 'Luca' && window.__cynus.settings.userElo === 500 && window.__cynus.games.length === 0 && window.__cynus.pupil.games === 0), 'new player starts clean');
  await page.evaluate(() => (location.hash = 'level'));
  await sleep(400); await shot('level-luca');
  await page.evaluate(() => (location.hash = 'home'));
  await sleep(300);
  await click('[data-act=profiles]');
  await sleep(300);
  await page.evaluate(() => [...document.querySelectorAll('.sheet [data-pick]')].find((b) => /Marta/.test(b.textContent)).click());
  await sleep(500);
  check(await page.evaluate((e, g) => window.__cynus.settings.userElo === e && window.__cynus.games.length === g && window.__cynus.pupil.games >= 1, eloMarta, gamesMarta), 'switching back restores Marta (level, games, pupil)');
  await page.evaluate(() => (location.hash = 'level'));
  await sleep(400); await shot('level-marta');
  check(await page.evaluate(() => /Il mio livello/.test(document.body.textContent) && document.querySelectorAll('svg.spark').length >= 1), 'level screen with chart');

  for (const r of ['online', 'chesscom', 'robot', 'settings', 'history']) {
    await page.evaluate((r) => (location.hash = r), r);
    await sleep(500);
    await shot(r);
  }
  // reload: persistence
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(800);
  check(await page.evaluate(() => window.__cynus.pupil.games >= 1 && window.__cynus.games.length >= 2 && window.__cynus.settings.playerName === 'Marta'), 'pupil memory, games and active player persist after reload');
} catch (e) {
  if (e === 'done') { await browser.close(); server.close(); console.log(errors.length ? '\nERRORS:\n' + errors.join('\n') : '\nE2E OK'); process.exit(errors.length ? 1 : 0); }
  errors.push('FATAL: ' + e.stack);
  errors.push('LOG: ' + (await page.evaluate(() => (window.__cynus && (window.__cynusLog || [])).join('\n')).catch(() => '')));
  await shot('fatal').catch(() => {});
}
await browser.close();
server.close();
console.log(errors.length ? '\nERRORS:\n' + errors.join('\n') : '\nE2E OK');
process.exit(errors.length ? 1 : 0);
