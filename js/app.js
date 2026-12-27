import { CynusRobot } from './cynus.js';
import { getEngine, MATE } from './engine.js';
import { Lichess, HUMANLIKE_BOTS } from './lichess.js';
import { PERSONAS, personaById, suggestPersona } from './personas.js';
import { newPupil, eloOf, levelName, CONCEPTS, learnFromGame } from './pupil.js';
import { GameSession } from './game.js';
import { Board, pieceUrl } from './board.js';
import { Chess, VAL, rotate180, diffSquares, expand as expandP, compress as compressP } from './chessutil.js';
import { applyPatches, misreadCandidates } from './vision.js';
import { planArrangement, START_PLACEMENT, describePiece, pieceWithArticle, countPieces as countPiecesP, pieceIndef } from './arrange.js';
import * as store from './store.js';
import { I } from './icons.js';
import { paramsForElo } from './human.js';
import { makeAnalyser, analysePlayer } from './analysis.js';
import { esc, fmtClock, logLines, onLog, sleep, log } from './util.js';

const APP_VERSION = '1.2.1';
const BLUEFY_URL = 'https://apps.apple.com/app/id1492822055';

// ------------------------------------------------------------------ state
const S = {
  settings: store.settings(),
  robot: new CynusRobot(),
  lichess: new Lichess(),
  session: null,
  pupil: null,
  games: [],
  connecting: false,
};
let engine = null;
const eng = () => (engine ||= getEngine());

const $app = document.getElementById('app');
const $tabs = document.getElementById('tabs');

// ------------------------------------------------------------------ helpers
let toastTimer;
function toast(msg, ms = 3200) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), ms);
}

let sheetEl = null;
function openSheet(html, bind, { dismissable = true, onClose } = {}) {
  closeSheet();
  const b = document.createElement('div');
  b.className = 'backdrop';
  b.innerHTML = `<div class="sheet"><div class="grab"></div>${html}</div>`;
  if (dismissable) b.addEventListener('click', (e) => { if (e.target === b) closeSheet(); });
  b._onClose = onClose;
  document.body.appendChild(b);
  sheetEl = b;
  bind?.(b.querySelector('.sheet'));
  return b;
}
function closeSheet() {
  if (sheetEl) { const f = sheetEl._onClose; sheetEl.remove(); sheetEl = null; f?.(); }
}
function confirmBox(title, text, ok = 'Conferma', danger = false) {
  return new Promise((res) => {
    let done = false;
    openSheet(`<h2>${esc(title)}</h2><p>${esc(text)}</p>
      <div class="btn-row"><button class="btn" data-x="no">Annulla</button><button class="btn ${danger ? 'danger' : 'primary'}" data-x="yes">${esc(ok)}</button></div>`,
    (el) => {
      el.querySelector('[data-x=no]').onclick = () => { done = true; closeSheet(); res(false); };
      el.querySelector('[data-x=yes]').onclick = () => { done = true; closeSheet(); res(true); };
    }, { onClose: () => { if (!done) res(false); } });
  });
}
function askPromotion(color) {
  return new Promise((res) => {
    let done = false;
    const pcs = ['q', 'r', 'b', 'n'];
    openSheet(`<h2>Promozione</h2><p>Scegli il pezzo.</p><div class="promo">${pcs.map((p) => `<button data-p="${p}" style="background-image:url(${pieceUrl({ color, type: p })})"></button>`).join('')}</div>`,
      (el) => el.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => { done = true; closeSheet(); res(b.dataset.p); })),
      { onClose: () => { if (!done) res(null); } });
  });
}

// tiny synthesized sounds
let actx;
function sound(kind) {
  if (!S.settings.sounds) return;
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    const t = actx.currentTime;
    const f = { move: 520, capture: 360, alert: 880, end: 660 }[kind] || 500;
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * 0.6, t + 0.12);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (kind === 'end' ? 0.5 : 0.14));
    o.connect(g).connect(actx.destination);
    o.start(t); o.stop(t + 0.55);
  } catch {}
}

let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.session && !S.session.result) { wakeLock = null; keepAwake(true); } });

const avatar = (name, color, cls = '') => `<div class="avatar ${cls}" style="background:${color}">${esc(name.replace(/^Il /, '')[0])}</div>`;
const go = (h) => { location.hash = h; };

// ------------------------------------------------------------------ robot
async function connectRobot(opts = {}) {
  if (!CynusRobot.isSupported()) { showBluetoothHelp(); return false; }
  S.connecting = true; render();
  try {
    const name = await S.robot.connect(opts);
    toast(`Collegato a ${name}`);
    S.robot.setVolume(S.settings.volume).catch(() => {});
    return true;
  } catch (e) {
    log('ble', 'connect error', e.name, e.message);
    if (e.message === 'NOT_A_CYNUS') toast('Quel dispositivo non è un robot Cynus. Riprova e scegli il robot.', 5000);
    // NotFoundError = list empty or closed by the user → explain what to check
    else showConnectHelp(e.name === 'NotFoundError' ? null : e.message);
    return false;
  } finally { S.connecting = false; render(); }
}
function showConnectHelp(err) {
  openSheet(`<h2>Non trovo il robot?</h2>
    ${err ? `<p class="small" style="color:var(--red)">Errore: ${esc(err)}</p>` : ''}
    <ol class="small" style="line-height:1.6;padding-left:18px;color:var(--text)">
      <li><b>Chiudi del tutto l’app ufficiale Cynus</b>: scorri dal basso verso l’alto, tienila e spingila via. Il robot accetta <b>un solo collegamento alla volta</b>: se l’app ufficiale è collegata, il robot diventa invisibile per tutti gli altri.</li>
      <li><b>Spegni e riaccendi il robot</b>, aspetta che lo schermo mostri la faccina.</li>
      <li>Usa <b>Bluefy</b> (non Safari). In Impostazioni iPhone → Bluefy, verifica che <b>Bluetooth</b> sia attivo.</li>
      <li>È normale che il robot <b>non compaia</b> in Impostazioni → Bluetooth dell’iPhone: quella lista mostra solo cuffie, casse e simili, non i dispositivi “Bluetooth Low Energy” come il Cynus.</li>
      <li>Tieni il telefono vicino al robot (meno di 2 metri).</li>
    </ol>
    <div class="btn-row mt"><button class="btn primary" data-x="retry">${I.bt} Riprova</button><button class="btn" data-x="all">Mostra tutti</button></div>
    <p class="tiny dim mt">“Mostra tutti” elenca ogni dispositivo Bluetooth vicino: scegli quello che inizia con CYNUS o CMR.</p>
    <p class="tiny dim">Se l’elenco non si apre: Impostazioni iPhone → Privacy e sicurezza → Bluetooth → attiva Bluefy.</p>`,
  (el) => {
    el.querySelector('[data-x=retry]').onclick = () => { closeSheet(); connectRobot(); };
    el.querySelector('[data-x=all]').onclick = () => { closeSheet(); connectRobot({ all: true }); };
  });
}

function showBluetoothHelp() {
  openSheet(`<h2>Bluetooth non disponibile</h2>
    <p>Safari e Chrome su iPhone non permettono alle pagine web di usare il Bluetooth. Per collegare il Cynus apri questa app in <b>Bluefy</b>, un browser gratuito che supporta Web Bluetooth.</p>
    <ol class="muted small" style="line-height:1.6;padding-left:18px">
      <li>Installa Bluefy dall’App Store.</li>
      <li>Apri Bluefy e vai a questo indirizzo:<br><code style="color:var(--text);-webkit-user-select:all;user-select:all">${esc(location.origin + location.pathname)}</code></li>
      <li>Accendi il robot e tocca “Collega robot”.</li>
    </ol>
    <div class="btn-row mt"><button class="btn" data-x="copy">${I.copy} Copia link</button><a class="btn primary" href="${BLUEFY_URL}" target="_blank" rel="noopener">Apri App Store</a></div>
    <p class="small dim mt">Puoi comunque giocare tutte le modalità sullo schermo, senza robot.</p>`,
  (el) => { el.querySelector('[data-x=copy]').onclick = () => { navigator.clipboard?.writeText(location.origin + location.pathname); toast('Link copiato'); }; });
}
S.robot.on('connection', () => render());
S.robot.on('battery', () => { if (route().name === 'robot' || route().name === 'home') render(); });
S.robot.on('info', () => { if (route().name === 'robot') render(); });

function robotCard() {
  const r = S.robot;
  const on = r.connected;
  const sub = on
    ? `Collegato${r.battery ? ` · batteria ${r.battery.percent}%${r.battery.charging ? ' ⚡' : ''}` : ''}`
    : S.connecting ? 'Ricerca in corso…' : 'Non collegato';
  return `<div class="card robot-card">
    <div class="robot-dot ${on ? 'on' : S.connecting ? 'wait' : ''}">${I.robot}</div>
    <div class="grow"><div style="font-weight:650">${esc(r.name || 'Robot Cynus')}</div><div class="small muted">${sub}</div></div>
    ${on ? `<button class="btn sm" data-act="robot-page">Gestisci</button>` : `<button class="btn sm primary" data-act="connect" ${S.connecting ? 'disabled' : ''}>${I.bt} Collega</button>`}
  </div>${on ? '' : `<button class="small muted" style="display:block;margin:8px 4px 0;text-decoration:underline" data-act="connect-help">Non trovi il robot?</button>`}`;
}

// ------------------------------------------------------------------ router
function route() {
  const h = location.hash.replace(/^#\/?/, '') || 'home';
  const [name, ...args] = h.split('/');
  return { name, args };
}
const TABS = [
  { id: 'home', label: 'Gioca', icon: I.play },
  { id: 'pupil', label: 'Allievo', icon: I.brain },
  { id: 'online', label: 'Online', icon: I.globe },
  { id: 'robot', label: 'Robot', icon: I.robot },
];
function renderTabs(name) {
  const hide = name === 'game' || name === 'welcome' || !store.activeProfile();
  $tabs.style.display = hide ? 'none' : '';
  const active = { opponents: 'home', setup: route().args[0] === 'pupil' ? 'pupil' : 'home', settings: 'robot', history: 'home', chesscom: 'online' }[name] || name;
  $tabs.innerHTML = TABS.map((t) => `<button class="${t.id === active ? 'on' : ''}" data-tab="${t.id}">${t.icon}<span>${t.label}</span></button>`).join('');
}
$tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) go(b.dataset.tab); });

let gameView = null;
function render() {
  const r = route();
  renderTabs(r.name);
  if (r.name === 'game') {
    if (!S.session) { go('home'); return; }
    if (!gameView || gameView.session !== S.session) mountGame();
    else gameView.update();
    return;
  }
  gameView = null;
  if (!store.activeProfile() && r.name !== 'welcome') { $app.innerHTML = `<div class="screen">${SCREENS.welcome()}</div>`; AFTER.welcome(); return; }
  const fn = SCREENS[r.name] || SCREENS.home;
  $app.innerHTML = `<div class="screen">${fn(...r.args)}</div>`;
  AFTER[r.name]?.(...r.args);
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });

// global action delegation
$app.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const a = el.dataset.act, arg = el.dataset.arg;
  const fn = ACTIONS[a];
  if (fn) fn(arg, el);
});

// ------------------------------------------------------------------ screens
const SCREENS = {};
const AFTER = {};
const ACTIONS = {
  connect: () => connectRobot(),
  'connect-help': () => showConnectHelp(null),
  disconnect: () => { S.robot.disconnect(); render(); },
  'robot-page': () => go('robot'),
  go: (h) => go(h),
  back: () => history.back(),
};

SCREENS.home = () => {
  const s = S.settings;
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Buongiorno' : hour < 18 ? 'Buon pomeriggio' : 'Buonasera';
  const pElo = S.pupil ? eloOf(S.pupil) : null;
  const sug = suggestPersona(s.userElo);
  const recent = S.games.slice(0, 3);
  return `
  <div class="top"><div><h1>${hello}</h1><div class="sub">Pronto per una partita, ${esc(s.playerName)}?</div></div>
    <div class="row" style="gap:8px"><button class="profile-chip" data-act="profiles" aria-label="Cambia giocatore">${avatar(s.playerName, store.activeProfile()?.color || '#5fdc8a', 'sm')}</button>
    <button class="icon-btn" data-act="go" data-arg="settings" aria-label="Impostazioni">${I.gear}</button></div></div>
  ${robotCard()}
  ${S.robot.connected ? `<button class="btn block mt" data-act="arrange">${I.scan} Rimetti a posto i pezzi</button>` : ''}
  ${!CynusRobot.isSupported() ? `<div class="banner mt" data-act="bthelp">Questo browser non supporta il Bluetooth. <b>Tocca qui</b> per sapere come collegare il robot da iPhone.</div>` : ''}
  <div class="eyebrow">Modalità</div>
  <div class="mode-grid">
    <button class="mode accent" data-act="go" data-arg="opponents"><div class="ic">${I.people}</div><div><h3>Avversari umani</h3><p>10 giocatori con stile e livello reali, da 400 a 2250.</p></div></button>
    <button class="mode accent2" data-act="go" data-arg="pupil"><div class="ic">${I.brain}</div><div><h3>${esc(S.pupil?.name || 'L’allievo')}</h3><p>${pElo ? `Livello ${pElo} · ${S.pupil.games} partite` : 'Un’IA che impara giocando con te.'}</p></div></button>
    <button class="mode wide" data-act="go" data-arg="online"><div class="ic">${I.globe}</div><div class="grow"><h3>Online su Lichess</h3><p>Persone reali e bot, con il robot che muove per l’avversario.</p></div><span class="chev">${I.chev}</span></button>
  </div>
  <div class="eyebrow">Il tuo livello</div>
  <button class="card tap row" style="width:100%;text-align:left" data-act="go" data-arg="level">
    <div class="grow"><div class="row" style="gap:10px;align-items:baseline"><span class="serif" style="font-size:34px;font-weight:600">${s.userElo}</span>${trendBadge()}</div><div class="small muted">${levelConfidence(s)}</div></div>
    <span class="chev">${I.chev}</span>
  </button>
  <button class="btn primary block mt" style="height:56px" data-act="quick-match">${I.play} Partita al mio livello · ${esc(sug.name)}</button>
  ${recent.length ? `<div class="eyebrow">Ultime partite</div><div class="card">${recent.map(gameRow).join('')}<button class="btn ghost block sm mt" data-act="go" data-arg="history">Tutte le partite</button></div>` : ''}
  `;
};
ACTIONS.bthelp = () => showBluetoothHelp();

function gameRow(g, extra = '') {
  const res = g.userScore === 1 ? ['Vinta', 'var(--green)'] : g.userScore === 0 ? ['Persa', 'var(--red)'] : ['Patta', 'var(--gold)'];
  const d = new Date(g.t);
  return `<div class="list-item">${avatar(g.opponent, g.color || '#888', 'sm')}
    <div class="grow"><div style="font-weight:600">${esc(g.opponent)} ${g.oppElo ? `<span class="elo">${g.oppElo}</span>` : ''}</div>
    <div class="tiny muted">${d.toLocaleDateString('it-IT')} · ${esc(g.reason || '')} · ${g.moves} mosse</div></div>
    ${extra}<b style="color:${res[1]};font-size:14px">${res[0]}</b></div>`;
}

SCREENS.opponents = () => {
  const ue = S.settings.userElo;
  return `<button class="back" data-act="back">${I.back} Indietro</button>
  <div class="top"><div><h1>Avversari</h1><div class="sub">Giocano come persone vere: sbagliano, si stancano, hanno le loro aperture.</div></div></div>
  ${PERSONAS.map((p) => `
    <button class="card tap row" style="width:100%;text-align:left" data-act="go" data-arg="setup/persona/${p.id}">
      ${avatar(p.name, p.color)}
      <div class="grow">
        <div class="row" style="gap:8px"><b style="font-size:16px">${esc(p.name)}</b><span class="elo">${p.elo}</span>${Math.abs(p.elo - ue) < 150 ? '<span class="tiny" style="color:var(--green);font-weight:700">ADATTO A TE</span>' : ''}</div>
        <div class="small muted">${p.age} anni · ${esc(p.city)} · ${esc(p.style)}</div>
        <div class="elo-bar"><i style="width:${Math.round((p.elo / 2300) * 100)}%"></i></div>
      </div><span class="chev">${I.chev}</span>
    </button>`).join('')}`;
};

// ---- setup
const setupState = { color: 'random', time: 'none', robot: true };
const TIMES = { none: null, '10+0': { minutes: 10, inc: 0 }, '15+10': { minutes: 15, inc: 10 }, '30+0': { minutes: 30, inc: 0 }, '60+0': { minutes: 60, inc: 0 } };
SCREENS.setup = (kind, id) => {
  let name, elo, color, bio, sub;
  if (kind === 'pupil') {
    const st = S.pupil; name = st.name; elo = eloOf(st); color = '#a98bf2'; bio = `${levelName(elo)}. Ha giocato ${st.games} partite con te e ricorda ognuna di esse.`; sub = 'Il tuo allievo';
  } else {
    const p = personaById(id) || PERSONAS[0]; name = p.name; elo = p.elo; color = p.color; bio = p.bio; sub = `${p.age} anni · ${p.city} · ${p.style}`;
  }
  const rs = setupState;
  const robotOn = S.robot.connected;
  return `<button class="back" data-act="back">${I.back} Indietro</button>
  <div class="center mt"><div style="display:flex;justify-content:center">${avatar(name, color, 'lg')}</div>
    <h1 class="serif" style="margin:14px 0 2px;font-size:30px">${esc(name)}</h1>
    <div class="muted small">${esc(sub)} · <span class="elo">${elo}</span></div>
    <p class="serif" style="font-size:16px;line-height:1.5;color:var(--text);margin:14px 10px 0;font-style:italic">“${esc(bio)}”</p></div>
  <div class="eyebrow">I tuoi pezzi</div>
  <div class="seg">${[['w', 'Bianco'], ['random', 'Casuale'], ['b', 'Nero']].map(([v, l]) => `<button class="${rs.color === v ? 'on' : ''}" data-act="set-color" data-arg="${v}">${l}</button>`).join('')}</div>
  <div class="eyebrow">Tempo</div>
  <div class="chips">${Object.keys(TIMES).map((k) => `<button class="chip ${rs.time === k ? 'on' : ''}" data-act="set-time" data-arg="${k}">${k === 'none' ? 'Senza orologio' : k}</button>`).join('')}</div>
  ${kind === 'pupil' ? '' : `<div class="eyebrow">Forza</div>
  <div class="card row"><div class="grow"><b>Adatta al mio livello</b><div class="small muted">${S.settings.adaptive ? `${esc(name)} giocherà a circa ${adaptiveElo()} con il suo stile, come un avversario del tuo livello.` : `${esc(name)} gioca alla sua forza naturale (${elo}).`}</div></div>
    <button class="toggle ${S.settings.adaptive ? 'on' : ''}" data-act="toggle-adaptive"></button></div>`}
  <div class="eyebrow">Scacchiera</div>
  <div class="card row"><div class="grow"><b>Gioca sul robot Cynus</b><div class="small muted">${robotOn ? 'Il robot muoverà i pezzi dell’avversario.' : 'Robot non collegato: si gioca sullo schermo.'}</div></div>
    ${robotOn ? `<button class="toggle ${rs.robot ? 'on' : ''}" data-act="toggle-robot"></button>` : `<button class="btn sm primary" data-act="connect">Collega</button>`}</div>
  <button class="btn primary block mt2" style="height:58px;font-size:17px" data-act="start" data-arg="${kind}/${id || ''}">Inizia la partita</button>`;
};
ACTIONS['set-color'] = (v) => { setupState.color = v; render(); };
ACTIONS['set-time'] = (v) => { setupState.time = v; render(); };
ACTIONS['toggle-robot'] = () => { setupState.robot = !setupState.robot; render(); };
ACTIONS['toggle-adaptive'] = () => { S.settings.adaptive = !S.settings.adaptive; store.saveSettings(S.settings); render(); };
ACTIONS['quick-match'] = () => go(`setup/persona/${suggestPersona(S.settings.userElo).id}`);
// Opponent strength for "adapt to my level": the player's rating, slightly varied
// so games are not all identical; a bit stronger when the player is on a winning streak.
function adaptiveElo() {
  return Math.max(350, Math.min(2400, Math.round(S.settings.userElo / 10) * 10));
}
ACTIONS.start = async (arg) => {
  const [kind, id] = arg.split('/');
  const userColor = setupState.color === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : setupState.color;
  let opponent;
  if (kind === 'pupil') opponent = { name: S.pupil.name, elo: eloOf(S.pupil), color: '#a98bf2', subtitle: levelName(eloOf(S.pupil)), pupilState: S.pupil };
  else {
    const p = personaById(id);
    if (S.settings.adaptive) {
      const elo = Math.max(350, Math.min(2400, adaptiveElo() + Math.round((Math.random() - 0.5) * 80)));
      // same personality (habits, openings, speed), strength set to the player's level
      const persona = { ...p, elo, params: paramsForElo(elo, p.over || {}) };
      opponent = { name: p.name, elo, color: p.color, subtitle: p.style, persona, adapted: true };
    } else opponent = { name: p.name, elo: p.elo, color: p.color, subtitle: p.style, persona: p };
  }
  startSession(new GameSession({
    mode: kind === 'pupil' ? 'pupil' : 'persona', userColor, opponent,
    robot: setupState.robot && S.robot.connected ? S.robot : null,
    engine: eng(), clock: TIMES[setupState.time], thinkSpeed: S.settings.thinkSpeed,
    verifyRobotMoves: S.settings.verifyRobotMoves, playerName: S.settings.playerName,
  }));
};

function startSession(sess) {
  S.session?.destroy();
  S.session = sess;
  sess.on('over', (info) => onGameOver(sess, info));
  sess.on('toast', (m) => toast(m));
  sess.on('move', ({ move, by }) => {
    sound(move.captured ? 'capture' : 'move');
    if (by === 'opponent' && navigator.vibrate) navigator.vibrate(30);
  });
  keepAwake(true);
  go('game');
  render();
  sess.start().catch((e) => { log('game', 'start failed', e.message); toast('Errore: ' + e.message); });
}

// ------------------------------------------------------------------ game view
function mountGame() {
  const sess = S.session;
  $app.innerHTML = `<div class="screen game-screen">
    <div class="row" style="justify-content:space-between;padding:0 4px">
      <button class="back" style="margin:0" data-g="leave">${I.back} Esci</button>
      <div class="row" style="gap:6px">
        <span class="small muted" data-g="robot-status"></span>
        <button class="icon-btn" style="width:36px;height:36px" data-g="menu">${I.list}</button>
      </div>
    </div>
    <div class="player" data-g="opp"></div>
    <div class="board-wrap" data-g="board"></div>
    <div class="player" data-g="me"></div>
    <div class="opening" data-g="opening"></div>
    <button class="clock-btn grey" data-g="clockbtn"></button>
    <div class="status-line" data-g="status"></div>
    <div class="moves" data-g="moves"></div>
    <div class="game-actions">
      <button class="btn" data-g="draw">${I.half} Patta</button>
      <button class="btn danger" data-g="resign">${I.flag} Abbandona</button>
    </div>
  </div>`;
  const q = (k) => $app.querySelector(`[data-g="${k}"]`);
  let flipped = false;
  const board = new Board(q('board'), { onMove: (m) => sess.userMove(m), askPromotion });
  let shownMismatch = null, shownDraw = false;

  const capturedHtml = (color) => {
    // pieces of `color` captured by the opponent
    const start = { p: 8, n: 2, b: 2, r: 2, q: 1 };
    const now = { p: 0, n: 0, b: 0, r: 0, q: 0 };
    for (const row of sess.game.board()) for (const s of row) if (s && s.color === color && s.type !== 'k') now[s.type]++;
    let html = '', mat = 0;
    for (const t of ['q', 'r', 'b', 'n', 'p']) for (let i = 0; i < Math.max(0, start[t] - now[t]); i++) { html += `<i style="background-image:url(${pieceUrl({ color, type: t })})"></i>`; mat += VAL[t]; }
    return { html, mat };
  };

  function playerHtml(side) {
    const isMe = side === 'me';
    const color = isMe ? sess.userColor : sess.oppColor;
    const o = sess.opponent;
    const name = isMe ? S.settings.playerName : o.name;
    const sub = isMe ? (sess.mode === 'lichess' ? (S.lichess.account?.username || '') : `${S.settings.userElo}`) : `${o.title ? o.title + ' · ' : ''}${o.elo || ''}`;
    const capt = capturedHtml(color === 'w' ? 'b' : 'w');
    const other = capturedHtml(color);
    const diff = Math.round((capt.mat - other.mat) / 100);
    const thinking = !isMe && ['thinking', 'opponentTurn'].includes(sess.status);
    return `${avatar(name || '?', isMe ? '#5fdc8a' : o.color || '#ccc', 'sm')}
      <div class="grow"><div class="name">${esc(name)} ${thinking ? '<span class="thinking"><i></i><i></i><i></i></span>' : ''}</div>
      <div class="meta"><span class="elo">${esc(sub || (color === 'w' ? 'Bianco' : 'Nero'))}</span><span class="captured">${capt.html}${diff > 0 ? `<b>+${diff}</b>` : ''}</span></div></div>
      ${sess.clocks ? `<div class="clock" data-clock="${color}">${fmtClock(sess.clockMs(color))}</div>` : ''}`;
  }

  function updateClocks() {
    if (!sess.clocks) return;
    for (const c of ['w', 'b']) {
      const el = $app.querySelector(`[data-clock="${c}"]`);
      if (!el) continue;
      const ms = sess.clockMs(c);
      el.textContent = fmtClock(ms);
      const running = !sess.result && sess.game.turn() === c && ['userTurn', 'opponentTurn', 'thinking'].includes(sess.status);
      el.className = 'clock' + (running ? (ms < 20000 ? ' low' : ' run') : '');
    }
  }

  function update() {
    const g = sess.game;
    const hist = sess.history;
    q('opp').innerHTML = playerHtml('opp');
    q('me').innerHTML = playerHtml('me');
    const userTurn = sess.status === 'userTurn' || sess.status === 'mismatch';
    const orientation = flipped ? sess.oppColor : sess.userColor;
    const screenInput = !sess.useRobot && userTurn;
    board.set({
      fen: g.fen(), orientation, lastMove: sess.lastMove,
      interactive: screenInput ? sess.userColor : false,
      bad: sess.mismatch?.diff || [], coords: S.settings.showCoords,
    });
    q('opening').textContent = sess.opening || '';
    // the big clock button: green = your move, red = opponent's move
    const btn = q('clockbtn');
    if (sess.result) {
      btn.className = 'clock-btn grey';
      btn.innerHTML = `Partita finita · ${esc(sess.result)}`;
    } else if (userTurn) {
      btn.className = 'clock-btn green';
      btn.innerHTML = `<span class="lamp"></span><span>TOCCA A TE<small>${sess.useRobot ? 'Muovi, poi premi l’orologio del robot (o qui)' : 'Muovi sulla scacchiera qui sopra'}</small></span>`;
    } else if (['thinking', 'opponentTurn', 'robotMoving'].includes(sess.status)) {
      btn.className = 'clock-btn red';
      btn.innerHTML = `<span class="lamp"></span><span>TURNO DI ${esc(sess.opponent.name.toUpperCase())}<small>${sess.status === 'robotMoving' ? 'Il robot sta muovendo, non toccare i pezzi' : 'Sta pensando…'}</small></span>`;
    } else {
      btn.className = 'clock-btn grey';
      btn.innerHTML = `<span>${esc(sess.message || 'Preparazione…')}</span>`;
    }
    q('status').textContent = sess.status === 'userTurn' ? '' : sess.message || '';
    q('robot-status').textContent = sess.robot ? (S.robot.connected ? '● Robot' : '○ Robot scollegato') : '';
    q('robot-status').style.color = sess.robot ? (S.robot.connected ? 'var(--green)' : 'var(--red)') : '';
    // moves
    let mv = '';
    for (let i = 0; i < hist.length; i++) {
      const n = Math.floor(i / 2) + 1;
      mv += `<span class="mv ${i === hist.length - 1 ? 'cur' : ''}">${i % 2 === 0 ? `<b>${n}.</b>` : ''}${esc(hist[i].san)}</span>`;
    }
    const mEl = q('moves');
    mEl.innerHTML = mv;
    mEl.scrollLeft = mEl.scrollWidth;
    q('draw').disabled = !!sess.result || hist.length < 2;
    q('resign').disabled = !!sess.result;
    updateClocks();

    // dialogs
    if (sess.mismatch && sess.mismatch !== shownMismatch && !sess.result) { shownMismatch = sess.mismatch; showMismatch(); }
    if (!sess.mismatch && shownMismatch) { shownMismatch = null; if (sheetEl?.dataset.kind === 'mismatch') closeSheet(); }
    if (sess.drawOffer === 'opponent' && !shownDraw) { shownDraw = true; showDrawOffer(); }
    if (!sess.drawOffer) shownDraw = false;
  }

  function showMismatch() {
    const mm = sess.mismatch;
    const title = mm.setup ? 'Sistema la scacchiera' : mm.robotFailed ? 'Controlla la mossa del robot' : mm.scanFailed ? 'Scansione non riuscita' : 'Mossa non riconosciuta';
    // per-square explanation: what the robot sees vs what should be there
    let details = '';
    const ref = mm.expected || null;
    if (mm.observed && ref && mm.diff?.length && mm.diff.length <= 6) {
      const o = expandP(mm.observed), e = expandP(ref);
      details = `<div class="card small mb" style="padding:10px 14px">${mm.diff.map((sq) => {
        const i = sqI(sq);
        const seen = o[i] === '.' ? 'vuota' : pieceWithArticle(o[i]);
        const want = e[i] === '.' ? 'vuota' : pieceWithArticle(e[i]);
        return `<div style="padding:3px 0"><b>${sq}</b> · il robot vede <b>${esc(seen)}</b>, dovrebbe essere <b>${esc(want)}</b></div>`;
      }).join('')}</div>`;
    }
    const text = mm.setup || mm.robotFailed
      ? 'Le case in rosso non corrispondono. Sistema i pezzi come sullo schermo e tocca “Ricontrolla”.'
      : mm.scanFailed ? 'Il robot non ha risposto. Controlla che sia acceso e collegato.'
      : `Il robot ha guardato tre volte ma non riconosce una mossa legale. Controlla le case ${mm.diff.join(', ')} e premi di nuovo l’orologio, oppure scegli la mossa che hai fatto:`;
    const canAccept = (mm.setup || mm.robotFailed) && mm.observed && mm.diff?.length && mm.diff.length <= 4;
    const sugg = (mm.suggestions || []).map((m, i) => `<button class="btn sm" data-s="${i}">${esc(m.san)}</button>`).join('');
    const b = openSheet(`<h2>${title}</h2><p>${esc(text)}</p>${details}${sugg ? `<div class="chips mb">${sugg}</div>` : ''}
      <div class="btn-row"><button class="btn" data-x="close">Chiudi</button><button class="btn primary" data-x="rescan">${I.scan} ${mm.setup || mm.robotFailed ? 'Ricontrolla' : 'Riscansiona'}</button></div>
      ${canAccept ? '<button class="btn ghost block mt" data-x="accept">I pezzi sono giusti: il robot legge male</button>' : ''}`,
    (el) => {
      el.querySelector('[data-x=close]').onclick = () => closeSheet();
      el.querySelector('[data-x=rescan]').onclick = () => { closeSheet(); shownMismatch = null; sess.rescan(); };
      el.querySelectorAll('[data-s]').forEach((x) => (x.onclick = () => { closeSheet(); sess.chooseSuggestion(mm.suggestions[+x.dataset.s]); }));
      const acc = el.querySelector('[data-x=accept]');
      if (acc) acc.onclick = async () => {
        closeSheet();
        if (await confirmBox('Confermi?', 'Controlla bene la scacchiera: se i pezzi sono davvero come sullo schermo, il robot ricorderà che su quelle case legge male e andrà avanti.', 'Sì, sono giusti')) {
          shownMismatch = null;
          sess.acceptBoardAsIs();
        } else { shownMismatch = null; update(); }
      };
    });
    b.dataset.kind = 'mismatch';
  }

  function showDrawOffer() {
    openSheet(`<h2>Proposta di patta</h2><p>${esc(sess.opponent.name)} ti propone la patta.</p>
      <div class="btn-row"><button class="btn" data-x="no">Rifiuta</button><button class="btn primary" data-x="yes">Accetta</button></div>`,
    (el) => {
      el.querySelector('[data-x=no]').onclick = () => { closeSheet(); sess.answerDraw(false); };
      el.querySelector('[data-x=yes]').onclick = () => { closeSheet(); sess.answerDraw(true); };
    });
  }

  $app.querySelector('.game-screen').addEventListener('click', async (e) => {
    const k = e.target.closest('[data-g]')?.dataset.g;
    if (k === 'leave') {
      if (!sess.result && sess.history.length) {
        const ok = await confirmBox('Uscire dalla partita?', sess.mode === 'lichess' ? 'La partita su Lichess continua: puoi riprenderla da “Online”.' : 'La partita in corso verrà abbandonata.', 'Esci', true);
        if (!ok) return;
        if (sess.mode !== 'lichess') sess.resign();
      }
      sess.destroy(); S.session = null; keepAwake(false); go(sess.mode === 'lichess' ? 'online' : sess.mode === 'pupil' ? 'pupil' : 'home');
    } else if (k === 'clockbtn') {
      if (sess.result) return showGameOverSheet(sess);
      if (sess.useRobot && (sess.status === 'userTurn' || sess.status === 'mismatch')) {
        S.robot.robotTurn().catch(() => toast('Robot non raggiungibile'));
        toast('Scansione in corso…', 1800);
      }
    } else if (k === 'resign') {
      if (await confirmBox('Abbandonare?', 'La partita sarà persa.', 'Abbandona', true)) sess.resign().catch((er) => toast(er.message));
    } else if (k === 'draw') {
      const r = await sess.offerDraw().catch((er) => { toast(er.message); return null; });
      if (r === 'declined') toast(`${sess.opponent.name} rifiuta la patta.`);
      if (r === 'sent') toast('Proposta inviata.');
    } else if (k === 'menu') {
      openSheet(`<h2>Partita</h2>
        <button class="btn block" data-x="flip">${I.flip} Gira la scacchiera</button>
        <button class="btn block mt" data-x="pgn">${I.copy} Copia PGN</button>
        ${sess.useRobot ? `<button class="btn block mt" data-x="scan">${I.scan} Ricontrolla la scacchiera</button>` : ''}`,
      (el) => {
        el.querySelector('[data-x=flip]').onclick = () => { flipped = !flipped; closeSheet(); update(); };
        el.querySelector('[data-x=pgn]').onclick = () => { navigator.clipboard?.writeText(sess.pgn()); toast('PGN copiato'); closeSheet(); };
        el.querySelector('[data-x=scan]') && (el.querySelector('[data-x=scan]').onclick = () => { closeSheet(); sess.recheckBoard(); });
      });
    }
  });

  sess.on('update', () => { if (gameView?.session === sess) update(); });
  sess.on('tick', () => { if (gameView?.session === sess) updateClocks(); });
  gameView = { session: sess, update };
  update();
}

// ------------------------------------------------------------------ game over
async function onGameOver(sess, info) {
  sound('end');
  keepAwake(false);
  const rec = {
    t: Date.now(), mode: sess.mode, opponent: sess.opponent.name, oppElo: sess.opponent.elo, color: sess.opponent.color,
    userColor: sess.userColor, result: info.result, reason: info.reason, userScore: info.userScore,
    moves: Math.ceil(sess.history.length / 2), pgn: sess.pgn(),
  };
  let eloChange = null;
  // Rated against offline opponents (personas and the pupil). A game abandoned in the
  // first moves says nothing about the player's strength, so it does not count.
  const rated = (sess.mode === 'persona' || sess.mode === 'pupil') && sess.history.length >= 10 && sess.opponent.elo;
  if (rated) {
    // the pupil's strength is only an estimate: a game against it counts a bit less
    eloChange = store.rateGame(S.settings, sess.opponent.elo, info.userScore, sess.mode === 'pupil' ? 150 : 80);
    await store.pushRating({ t: rec.t, elo: S.settings.userElo, delta: eloChange, opp: sess.opponent.name, oppElo: sess.opponent.elo, score: info.userScore, mode: sess.mode }).catch(() => {});
    S.ratingHist = await store.ratingHistory().catch(() => S.ratingHist);
  }
  rec.eloChange = eloChange;
  await store.addGame(rec).catch(() => {});
  S.games = await store.games();
  sess.gameRec = rec;
  sess.gameOverInfo = { ...info, eloChange };
  showGameOverSheet(sess);
  sess.analyser = makeAnalyser(eng(), 11);
  if (sess.mode === 'pupil' && sess.history.length >= 2) await runPupilLearning(sess, info);
  if (sess.mode !== 'lichess' && sess.history.length >= 6) runPlayerAnalysis(sess);
}

// How well did the player play? Stored with the game and in the rating history.
async function runPlayerAnalysis(sess) {
  sess.analysing = true;
  const box = () => sheetEl?.querySelector('[data-x=acc]');
  try {
    const res = await analysePlayer(sess.history, sess.userColor, sess.analyser, (p) => { sess.accProgress = p; const b = box(); if (b) b.innerHTML = accHtml(sess); });
    sess.accuracy = res;
    if (res) {
      await store.updateGame(sess.gameRec.t, { accuracy: res.accuracy, acpl: res.acpl, blunders: res.blunders, mistakes: res.mistakes });
      const h = await store.ratingHistory();
      const last = h[h.length - 1];
      if (last && last.t === sess.gameRec.t) { Object.assign(last, { accuracy: res.accuracy, blunders: res.blunders }); await store.set(`rating:${store.activeProfileId()}`, h); }
      else await store.pushRating({ t: sess.gameRec.t, elo: S.settings.userElo, delta: 0, opp: sess.opponent.name, oppElo: sess.opponent.elo, score: sess.userScore, mode: sess.mode, accuracy: res.accuracy, blunders: res.blunders, unrated: true });
      S.games = await store.games();
      S.ratingHist = await store.ratingHistory();
    }
  } catch (e) { log('analysis', 'failed', e.message); }
  finally { sess.analysing = false; const b = box(); if (b) b.innerHTML = accHtml(sess); }
}
function accHtml(sess) {
  if (sess.accuracy) {
    const a = sess.accuracy;
    const col = a.accuracy >= 85 ? 'var(--green)' : a.accuracy >= 70 ? 'var(--gold)' : 'var(--red)';
    return `<div class="card row mt" style="gap:16px"><div class="serif" style="font-size:34px;font-weight:600;color:${col}">${a.accuracy}%</div>
      <div class="grow small"><b>Precisione delle tue mosse</b><div class="muted">${a.blunders} errori gravi · ${a.mistakes} errori · ${a.inaccuracies} imprecisioni</div></div></div>`;
  }
  if (sess.analysing) return `<div class="card row mt"><div class="spinner"></div><div class="grow small"><b>Analizzo le tue mosse…</b><div class="progress mt"><i style="width:${Math.round((sess.accProgress || 0) * 100)}%"></i></div></div></div>`;
  return '';
}

function showGameOverSheet(sess) {
  const info = sess.gameOverInfo || { userScore: sess.userScore, reason: sess.reason };
  const title = info.userScore === 1 ? 'Hai vinto!' : info.userScore === 0 ? 'Hai perso' : 'Patta';
  const ch = info.eloChange;
  openSheet(`<div class="result-big" style="color:${info.userScore === 1 ? 'var(--green)' : info.userScore === 0 ? 'var(--red)' : 'var(--gold)'}">${title}</div>
    <div class="result-sub">${esc(sess.result || '')} · ${esc(info.reason || '')}${ch != null ? ` · il tuo livello ${S.settings.userElo} (${ch >= 0 ? '+' : ''}${ch})` : ''}</div>
    <div data-x="acc">${accHtml(sess)}</div>
    <div data-x="learn"></div>
    <div class="btn-row mt"><button class="btn" data-x="home">Menu</button>${sess.mode !== 'lichess' ? '<button class="btn primary" data-x="again">Rivincita</button>' : ''}</div>
    ${S.robot.connected ? `<button class="btn block mt" data-x="arrange">${I.scan} Rimetti a posto i pezzi</button>` : ''}
    <button class="btn ghost block mt" data-x="pgn">${I.copy} Copia PGN</button>`,
  (el) => {
    const arr = el.querySelector('[data-x=arrange]');
    if (arr) arr.onclick = () => { closeSheet(); sess.destroy(); S.session = null; go('robot'); setTimeout(() => arrangeBoard(), 200); };
    el.querySelector('[data-x=home]').onclick = () => { closeSheet(); sess.destroy(); S.session = null; go(sess.mode === 'pupil' ? 'pupil' : sess.mode === 'lichess' ? 'online' : 'home'); };
    el.querySelector('[data-x=pgn]').onclick = () => { navigator.clipboard?.writeText(sess.pgn()); toast('PGN copiato'); };
    const again = el.querySelector('[data-x=again]');
    if (again) again.onclick = () => {
      closeSheet();
      let opp = sess.mode === 'pupil' ? { ...sess.opponent, elo: eloOf(S.pupil), pupilState: S.pupil } : sess.opponent;
      if (sess.mode === 'persona' && sess.opponent.adapted) {
        // rematch follows the player's updated level
        const p = personaById(sess.opponent.persona.id);
        const elo = adaptiveElo();
        opp = { ...sess.opponent, elo, persona: { ...p, elo, params: paramsForElo(elo, p.over || {}) } };
      }
      startSession(new GameSession({
        mode: sess.mode, userColor: sess.oppColor, opponent: opp, robot: sess.robot && S.robot.connected ? S.robot : null,
        engine: eng(), clock: sess.clock, thinkSpeed: S.settings.thinkSpeed, verifyRobotMoves: S.settings.verifyRobotMoves, playerName: S.settings.playerName,
      }));
    };
    if (sess.learnEntry) renderLearnBox(el.querySelector('[data-x=learn]'), sess.learnEntry);
    else if (sess.learning) el.querySelector('[data-x=learn]').innerHTML = learnProgressHtml(sess.learnProgress || 0);
  });
}
const learnProgressHtml = (p) => `<div class="card"><div class="row"><div class="spinner"></div><div class="grow"><b>${esc(S.pupil.name)} ripensa alla partita…</b><div class="progress mt"><i style="width:${Math.round(p * 100)}%"></i></div></div></div></div>`;
function renderLearnBox(el, entry) {
  if (!el) return;
  el.innerHTML = `<div class="card"><div class="small muted mb">Il diario di ${esc(S.pupil.name)}</div>${entry.text.map((t) => `<p class="serif" style="margin:6px 0;font-size:15.5px;line-height:1.45">${esc(t)}</p>`).join('')}</div>`;
}

async function runPupilLearning(sess, info) {
  sess.learning = true;
  const analyse = sess.analyser || makeAnalyser(eng(), 11);
  try {
    const entry = await learnFromGame(S.pupil, {
      history: sess.history, pupilColor: sess.oppColor, result: info.result, record: sess.pupil.record, analyse,
      onProgress: (p) => { sess.learnProgress = p; const box = sheetEl?.querySelector('[data-x=learn]'); if (box) box.innerHTML = learnProgressHtml(p); },
    });
    await store.savePupil(S.pupil);
    sess.learnEntry = entry;
    renderLearnBox(sheetEl?.querySelector('[data-x=learn]'), entry);
  } catch (er) {
    log('pupil', 'learning failed', er.message);
    toast('Apprendimento non riuscito: ' + er.message);
  } finally { sess.learning = false; }
}

// ------------------------------------------------------------------ pupil screen
SCREENS.pupil = () => {
  const st = S.pupil;
  const elo = eloOf(st);
  const prog = [{ elo: st.progress.length ? Math.max(200, st.progress[0].elo - 30) : elo }, ...st.progress].map((p) => p.elo);
  return `<div class="top"><div><h1>${esc(st.name)}</h1><div class="sub">La tua IA allieva</div></div><button class="icon-btn" data-act="pupil-settings">${I.gear}</button></div>
  <div class="hero">
    <div class="row"><div class="grow"><div class="small muted">Forza stimata</div><div class="k">${elo}</div><div class="small" style="color:#c9b8ff">${levelName(elo)}</div></div>
    <div style="text-align:right" class="small muted"><div><b style="color:var(--text)">${st.games}</b> partite</div><div>${st.wins} vinte · ${st.draws} patte · ${st.losses} perse</div></div></div>
    ${prog.length > 1 ? sparkline(prog) : '<p class="small muted" style="margin:14px 0 0">Ha appena imparato come si muovono i pezzi. Ogni partita con te lo farà crescere: ricorda le posizioni, analizza i propri errori e capisce i concetti uno alla volta.</p>'}
  </div>
  <button class="btn primary block mt" style="height:56px" data-act="go" data-arg="setup/pupil">Gioca con ${esc(st.name)}</button>
  <div class="eyebrow">Cosa ha capito finora</div>
  <div class="card">${Object.entries(CONCEPTS).map(([k, c]) => `<div class="concept"><div class="lbl"><span>${c.label}</span><span>${Math.round((st.concepts[k] || 0) * 100)}%</span></div><div class="bar"><i style="width:${Math.round((st.concepts[k] || 0) * 100)}%"></i></div><div class="d">${c.desc}</div></div>`).join('')}
    <div class="small dim mt">Memoria: ${Object.keys(st.openings).length} posizioni d’apertura, ${Object.keys(st.mistakes).length} errori da non ripetere.</div></div>
  <div class="eyebrow">Diario</div>
  ${st.diary.length ? `<div class="diary">${st.diary.slice(0, 30).map((d) => `<div class="entry ${d.result < 0 ? 'win' : d.result > 0 ? 'loss' : 'draw'}"><h4>Partita ${d.game} · ${new Date(d.t).toLocaleDateString('it-IT')} · ${d.result > 0 ? 'ha vinto' : d.result < 0 ? 'ha perso' : 'patta'}</h4>${d.text.map((t) => `<p>${esc(t)}</p>`).join('')}</div>`).join('')}</div>` : '<div class="card small muted">Il diario si riempirà dopo la prima partita.</div>'}`;
};
function sparkline(vals) {
  const w = 300, h = 80, min = Math.min(...vals) - 20, max = Math.max(...vals) + 20;
  const pts = vals.map((v, i) => [(i / (vals.length - 1)) * w, h - ((v - min) / (max - min)) * h]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  return `<svg class="spark mt" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><defs><linearGradient id="sg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#a98bf2" stop-opacity=".35"/><stop offset="1" stop-color="#a98bf2" stop-opacity="0"/></linearGradient></defs>
    <path d="${d} L${w},${h} L0,${h} Z" fill="url(#sg)"/><path d="${d}" fill="none" stroke="#c9b8ff" stroke-width="2.2" vector-effect="non-scaling-stroke"/></svg>`;
}
ACTIONS['pupil-settings'] = () => {
  const st = S.pupil;
  openSheet(`<h2>Impostazioni allievo</h2>
    <label class="field"><span>Nome</span><input class="input" data-x="name" value="${esc(st.name)}" maxlength="20"></label>
    <div class="field"><span>Velocità di apprendimento</span><div class="seg">${[[0.5, 'Lenta'], [1, 'Normale'], [2, 'Veloce']].map(([v, l]) => `<button class="${st.learnRate === v ? 'on' : ''}" data-lr="${v}">${l}</button>`).join('')}</div></div>
    <label class="field"><span>Livello massimo che può raggiungere</span><select class="input" data-x="max">${[800, 1200, 1600, 2000, 2400, 2600].map((v) => `<option value="${v}" ${st.maxElo === v ? 'selected' : ''}>${v === 2600 ? 'Nessun limite' : v}</option>`).join('')}</select></label>
    <button class="btn primary block mt" data-x="save">Salva</button>
    <button class="btn danger block mt" data-x="reset">Ricomincia da zero</button>`,
  (el) => {
    let lr = st.learnRate;
    el.querySelectorAll('[data-lr]').forEach((b) => (b.onclick = () => { lr = +b.dataset.lr; el.querySelectorAll('[data-lr]').forEach((x) => x.classList.toggle('on', x === b)); }));
    el.querySelector('[data-x=save]').onclick = async () => {
      st.name = el.querySelector('[data-x=name]').value.trim() || 'Nova';
      st.learnRate = lr; st.maxElo = +el.querySelector('[data-x=max]').value;
      await store.savePupil(st); closeSheet(); render();
    };
    el.querySelector('[data-x=reset]').onclick = async () => {
      closeSheet();
      if (await confirmBox('Ricominciare da zero?', `${st.name} dimenticherà tutto quello che ha imparato. Non si può annullare (fai prima un backup dalle impostazioni).`, 'Cancella memoria', true)) {
        S.pupil = newPupil(st.name); await store.savePupil(S.pupil); render();
      }
    };
  });
};

// ------------------------------------------------------------------ online
const onlineState = { time: '15+10', rated: false, color: 'random', level: 2, friend: '', searching: null, ongoing: [] };
const ONLINE_TIMES = { '10+0': [10, 0], '10+5': [10, 5], '15+10': [15, 10], '30+0': [30, 0], '30+20': [30, 20] };
SCREENS.online = () => {
  const L = S.lichess;
  if (!L.loggedIn) {
    return `<div class="top"><div><h1>Online</h1><div class="sub">Gioca con persone vere sulla scacchiera fisica</div></div></div>
    <div class="hero"><h2>Lichess</h2><p class="muted" style="margin:6px 0 14px;line-height:1.45">Il sito di scacchi gratuito e open source. Usa la <b style="color:var(--text)">Board API ufficiale</b> pensata per le scacchiere elettroniche: tu muovi sul Cynus, il robot muove per il tuo avversario online.</p>
      <button class="btn primary block" data-act="li-login">Accedi con Lichess</button></div>
    <details class="card mt"><summary class="small" style="cursor:pointer">Accesso alternativo con token personale</summary>
      <p class="small muted">Crea un token su <a href="https://lichess.org/account/oauth/token/create?scopes[]=board:play&scopes[]=challenge:write&description=Cynus" target="_blank" rel="noopener">lichess.org</a> con i permessi <b>board:play</b> e <b>challenge:write</b>, poi incollalo qui.</p>
      <input class="input" data-x="token" placeholder="lip_…" autocomplete="off"><button class="btn block mt" data-act="li-token">Usa token</button></details>
    <button class="card tap row mt" style="width:100%;text-align:left" data-act="go" data-arg="chesscom"><div class="grow"><b>E Chess.com?</b><div class="small muted">Perché non è disponibile e quali alternative ci sono</div></div><span class="chev">${I.chev}</span></button>`;
  }
  const a = L.account;
  const o = onlineState;
  const perf = (k) => a?.perfs?.[k]?.rating ? `${a.perfs[k].rating}${a.perfs[k].prov ? '?' : ''}` : '—';
  return `<div class="top"><div><h1>Online</h1><div class="sub">Lichess · ${esc(a?.username || '…')}</div></div><button class="icon-btn" data-act="li-logout" title="Esci">${I.flag}</button></div>
  <div class="card"><div class="kv"><span>Rapid</span><b>${perf('rapid')}</b><span>Classical</span><b>${perf('classical')}</b><span>Robot</span><b style="color:${S.robot.connected ? 'var(--green)' : 'var(--muted)'}">${S.robot.connected ? 'collegato' : 'non collegato — si gioca sullo schermo'}</b></div></div>
  ${o.ongoing.length ? `<div class="eyebrow">Partite in corso</div><div class="card">${o.ongoing.map((g) => `<div class="list-item"><div class="grow"><b>${esc(g.opponent?.username || 'Avversario')}</b><div class="tiny muted">${g.isMyTurn ? 'Tocca a te' : 'Tocca all’avversario'} · ${esc(g.speed || '')}</div></div><button class="btn sm primary" data-act="li-resume" data-arg="${g.gameId}">Riprendi</button></div>`).join('')}</div>` : ''}
  <div class="eyebrow">Tempo di gioco</div>
  <div class="chips">${Object.keys(ONLINE_TIMES).map((k) => `<button class="chip ${o.time === k ? 'on' : ''}" data-act="li-time" data-arg="${k}">${k}</button>`).join('')}</div>
  <div class="small dim mt">Lichess consente alle scacchiere fisiche solo partite Rapid e Classical con sconosciuti. Il robot impiega qualche secondo per mossa: consigliato 15+10 o più.</div>
  <div class="eyebrow">I tuoi pezzi</div>
  <div class="seg">${[['white', 'Bianco'], ['random', 'Casuale'], ['black', 'Nero']].map(([v, l]) => `<button class="${o.color === v ? 'on' : ''}" data-act="li-color" data-arg="${v}">${l}</button>`).join('')}</div>
  <div class="eyebrow">Persone reali</div>
  <div class="card"><div class="row"><div class="grow"><b>Partita valida per il punteggio</b><div class="small muted">Rated: cambia il tuo Elo Lichess</div></div><button class="toggle ${o.rated ? 'on' : ''}" data-act="li-rated"></button></div>
    <button class="btn primary block mt" data-act="li-seek">${I.people} Cerca un avversario</button></div>
  <div class="eyebrow">Bot che giocano come umani</div>
  <div class="card">${HUMANLIKE_BOTS.map((b) => `<div class="list-item"><div class="grow"><b>${b.label}</b><div class="tiny muted">${b.desc}</div></div><button class="btn sm" data-act="li-bot" data-arg="${b.id}">Sfida</button></div>`).join('')}<div class="tiny dim mt">I bot Maia rispondono solo quando sono online.</div></div>
  <div class="eyebrow">Stockfish di Lichess</div>
  <div class="card"><div class="chips">${[1, 2, 3, 4, 5, 6, 7, 8].map((l) => `<button class="chip ${o.level === l ? 'on' : ''}" data-act="li-level" data-arg="${l}">${l}</button>`).join('')}</div><button class="btn block mt" data-act="li-ai">Gioca contro il livello ${o.level}</button></div>
  <div class="eyebrow">Sfida un amico</div>
  <div class="card"><input class="input" data-x="friend" placeholder="Nome utente Lichess" value="${esc(o.friend)}" autocapitalize="off" autocorrect="off"><button class="btn block mt" data-act="li-friend">Invia sfida</button></div>
  <div class="banner info mt">Fair play: durante le partite online l’app non mostra valutazioni né suggerimenti. Il robot esegue soltanto le mosse del tuo avversario.</div>
  <button class="card tap row mt" style="width:100%;text-align:left" data-act="go" data-arg="chesscom"><div class="grow"><b>E Chess.com?</b><div class="small muted">Perché non è disponibile e quali alternative ci sono</div></div><span class="chev">${I.chev}</span></button>`;
};
AFTER.online = async () => {
  const L = S.lichess;
  if (!L.loggedIn) return;
  L.startEvents();
  try {
    if (!L.account) { await L.getAccount(); render(); }
    const r = await L.ongoing();
    const list = (r.nowPlaying || []).filter((g) => g.variant?.key === 'standard' || !g.variant);
    const changed = JSON.stringify(list.map((g) => g.gameId + g.isMyTurn)) !== JSON.stringify(onlineState.ongoing.map((g) => g.gameId + g.isMyTurn));
    onlineState.ongoing = list;
    if (changed && route().name === 'online') render();
  } catch (e) { toast(e.message); }
};
Object.assign(ACTIONS, {
  'li-login': () => S.lichess.login(),
  'li-token': async () => {
    const t = $app.querySelector('[data-x=token]').value.trim();
    if (!t) return;
    S.lichess.setToken(t);
    try { await S.lichess.getAccount(); toast('Accesso effettuato'); } catch (e) { S.lichess.setToken(null); toast('Token non valido: ' + e.message); }
    render();
  },
  'li-logout': async () => { if (await confirmBox('Uscire da Lichess?', 'Dovrai accedere di nuovo per giocare online.', 'Esci')) { await S.lichess.logout(); render(); } },
  'li-time': (k) => { onlineState.time = k; render(); },
  'li-color': (c) => { onlineState.color = c; render(); },
  'li-rated': () => { onlineState.rated = !onlineState.rated; render(); },
  'li-level': (l) => { onlineState.level = +l; render(); },
  'li-seek': () => liSeek(),
  'li-ai': async () => {
    const [m, i] = ONLINE_TIMES[onlineState.time];
    try { const g = await S.lichess.challengeAI({ level: onlineState.level, minutes: m, increment: i, color: onlineState.color }); pendingGame = g.id; openLichessGame(g.id); } catch (e) { toast('Errore: ' + e.message); }
  },
  'li-bot': (id) => liChallenge(id),
  'li-friend': () => { const u = $app.querySelector('[data-x=friend]').value.trim(); onlineState.friend = u; if (u) liChallenge(u); },
  'li-resume': (id) => openLichessGame(id),
});

let pendingGame = null, waitingChallenge = null;
S.lichess.on('event', (e) => {
  if (e.type === 'gameStart') {
    const id = e.game?.gameId || e.game?.id;
    if (!id) return;
    if (onlineState.searching) { onlineState.searching.abort(); onlineState.searching = null; }
    if (waitingChallenge || pendingGame === id || (sheetEl?.dataset.kind === 'seek')) {
      waitingChallenge = null;
      closeSheet();
      if (!(S.session && S.session.lichessGameId === id)) openLichessGame(id);
    } else if (!S.session) {
      toast('Una partita Lichess è iniziata: aprila da “Partite in corso”.');
      if (route().name === 'online') AFTER.online();
    }
  } else if (e.type === 'challengeDeclined' && waitingChallenge && e.challenge?.id === waitingChallenge) {
    waitingChallenge = null; closeSheet(); toast(`Sfida rifiutata${e.challenge.declineReason ? ': ' + e.challenge.declineReason : ''}`);
  } else if (e.type === 'challengeCanceled' && waitingChallenge && e.challenge?.id === waitingChallenge) {
    waitingChallenge = null; closeSheet();
  }
});

function waitingSheet(title, text, onCancel) {
  const b = openSheet(`<div class="center"><div class="spinner" style="margin:10px auto 16px;width:34px;height:34px"></div><h2>${esc(title)}</h2><p>${esc(text)}</p></div><button class="btn block" data-x="cancel">Annulla</button>`,
    (el) => { el.querySelector('[data-x=cancel]').onclick = () => { closeSheet(); onCancel(); }; }, { dismissable: false });
  return b;
}
function liSeek() {
  const [m, i] = ONLINE_TIMES[onlineState.time];
  const ctrl = new AbortController();
  onlineState.searching = ctrl;
  const b = waitingSheet('Ricerca avversario…', `Partita ${onlineState.time}${onlineState.rated ? ' rated' : ' amichevole'} con una persona reale.`, () => { ctrl.abort(); onlineState.searching = null; });
  b.dataset.kind = 'seek';
  S.lichess.startEvents();
  S.lichess.seek({ minutes: m, increment: i, rated: onlineState.rated, color: onlineState.color }, ctrl.signal)
    .then(async () => {
      // The server closes the seek when paired (or expired). If the event stream
      // missed gameStart, find the new game in the ongoing list.
      if (ctrl.signal.aborted) return;
      await sleep(2500);
      if (S.session?.mode === 'lichess' && !S.session.result) return;
      onlineState.searching = null;
      const r = await S.lichess.ongoing().catch(() => null);
      const g = r?.nowPlaying?.[0];
      closeSheet();
      if (g) openLichessGame(g.gameId); else toast('Nessun avversario trovato: riprova.');
    })
    .catch((e) => { if (!ctrl.signal.aborted) { closeSheet(); toast('Ricerca non riuscita: ' + e.message); } });
}
async function liChallenge(user) {
  const [m, i] = ONLINE_TIMES[onlineState.time];
  S.lichess.startEvents();
  try {
    const c = await S.lichess.challengeUser(user, { minutes: m, increment: i, rated: onlineState.rated, color: onlineState.color });
    const id = c.challenge?.id || c.id;
    waitingChallenge = id;
    pendingGame = id; // a challenge id becomes the game id when accepted
    waitingSheet(`In attesa di ${user}…`, 'La sfida è stata inviata.', () => { S.lichess.cancelChallenge(id); waitingChallenge = null; });
  } catch (e) { toast('Sfida non riuscita: ' + e.message); }
}
async function openLichessGame(id) {
  if (!S.lichess.account) await S.lichess.getAccount().catch(() => {});
  startSession(new GameSession({
    mode: 'lichess', userColor: 'w', opponent: { name: 'Lichess', elo: null, color: '#ddd' },
    robot: S.robot.connected ? S.robot : null, engine: null, clock: null, lichess: S.lichess, lichessGameId: id,
    thinkSpeed: 1, verifyRobotMoves: S.settings.verifyRobotMoves, playerName: S.lichess.account?.username || S.settings.playerName,
  }));
}

SCREENS.chesscom = () => `<button class="back" data-act="back">${I.back} Indietro</button>
  <div class="top"><div><h1>Chess.com</h1><div class="sub">Perché non è (ancora) qui</div></div></div>
  <div class="card"><p style="margin:0;line-height:1.55">Chess.com <b>non offre un’API pubblica per giocare</b>: le sue API servono solo a leggere dati (profili, partite archiviate). Le scacchiere elettroniche funzionano su Chess.com solo tramite integrazioni stipulate direttamente con il produttore.</p>
  <p class="muted" style="line-height:1.55">Automatizzare il sito con trucchi non ufficiali viola i termini di servizio e può far chiudere il tuo account per motivi di fair play. Per questo l’app non lo fa.</p></div>
  <div class="eyebrow">Cosa puoi fare</div>
  <div class="card"><div class="list-item"><div class="grow"><b>Gioca su Lichess</b><div class="small muted">Stesso tipo di esperienza, con persone reali, gratis e ufficiale.</div></div><button class="btn sm primary" data-act="go" data-arg="online">Apri</button></div>
  <div class="list-item"><div class="grow"><b>Chiedi a Manya</b><div class="small muted">Il produttore indica il collegamento a Chess.com tra le funzioni future della sua app: è l’unica strada ufficiale.</div></div></div>
  <div class="list-item"><div class="grow"><b>CynusLink (avanzato)</b><div class="small muted">Progetto open source con una scheda ESP32 che fa sembrare il Cynus una scacchiera “Millennium ChessLink”. Funziona con software per PC, non con l’iPhone.</div></div></div></div>`;

// ------------------------------------------------------------------ robot screen
SCREENS.robot = () => {
  const r = S.robot;
  const on = r.connected;
  return `<div class="top"><div><h1>Robot</h1><div class="sub">Manya Cynus · protocollo BLE v3.9</div></div><button class="icon-btn" data-act="go" data-arg="settings">${I.gear}</button></div>
  ${robotCard()}
  ${!CynusRobot.isSupported() ? `<div class="banner mt" data-act="bthelp">Bluetooth non disponibile in questo browser. <b>Tocca qui</b> per istruzioni (serve Bluefy su iPhone).</div>` : ''}
  ${on ? `
  <div class="eyebrow">Informazioni</div>
  <div class="card kv"><span>Nome</span><b>${esc(r.name || '')}</b><span>Firmware</span><b>${esc(r.info.firmware || '…')}</b><span>Hardware</span><b>${esc(r.info.hardware || '…')}</b><span>Seriale</span><b class="tiny" style="font-family:var(--mono)">${esc(r.info.serial || '…')}</b><span>Batteria</span><b>${r.battery ? `${r.battery.volts.toFixed(1)} V · ${r.battery.percent}%${r.battery.charging ? ' · in carica' : ''}` : '…'}</b></div>
  <button class="btn primary block mt" style="height:56px" data-act="arrange">${I.scan} Rimetti a posto i pezzi</button>
  <div class="eyebrow">Controlli</div>
  <div class="card">
    <div class="field" style="margin-top:0"><span>Volume · <b data-x="volv">${S.settings.volume}</b></span><input type="range" min="0" max="100" step="5" value="${S.settings.volume}" data-x="vol"></div>
    <div class="btn-row mt"><button class="btn sm" data-act="r-scan">${I.scan} Scansiona</button><button class="btn sm" data-act="r-battery">${I.battery} Batteria</button></div>
    <div class="btn-row mt"><button class="btn sm" data-act="r-reset">Braccio pronto</button><button class="btn sm" data-act="r-fold">Ripiega braccio</button></div>
    <div class="btn-row mt"><button class="btn sm" data-act="r-hello">Prova display</button><button class="btn sm" data-act="r-audio">Prova audio</button></div>
    <button class="btn sm danger block mt" data-act="disconnect">Disconnetti</button>
  </div>
  <div data-x="scanres"></div>` : ''}
  <div class="eyebrow">Come si gioca</div>
  <div class="card small" style="line-height:1.6">
    <p style="margin:0 0 8px"><b>1.</b> Metti i pezzi nella posizione iniziale. Il robot sta dal lato dei neri; se scegli il nero l’app gira la scacchiera logica e il robot gioca col bianco.</p>
    <p style="margin:0 0 8px"><b>2.</b> Quando il pulsante è <b style="color:var(--green)">verde</b> tocca a te: muovi il pezzo e premi l’orologio sul robot. La telecamera legge la tua mossa.</p>
    <p style="margin:0 0 8px"><b>3.</b> Quando è <b style="color:var(--red)">rosso</b> l’avversario sta pensando o il braccio sta muovendo: non toccare i pezzi.</p>
    <p style="margin:0"><b>4.</b> Se la telecamera vede qualcosa di strano l’app evidenzia in rosso le case da controllare.</p>
  </div>
  <div class="eyebrow">Registro comunicazioni</div>
  <div class="log" data-x="log">${esc(logLines.slice(-200).join('\n'))}</div>
  <button class="btn ghost block sm mt" data-act="copy-log">${I.copy} Copia registro</button>`;
};
let unLog = null;
AFTER.robot = () => {
  const lg = $app.querySelector('[data-x=log]');
  if (lg) lg.scrollTop = lg.scrollHeight;
  unLog?.();
  unLog = onLog((line) => { const l = $app.querySelector('[data-x=log]'); if (!l) { unLog?.(); unLog = null; return; } l.textContent += '\n' + line; l.scrollTop = l.scrollHeight; });
  const vol = $app.querySelector('[data-x=vol]');
  if (vol) {
    vol.oninput = () => { $app.querySelector('[data-x=volv]').textContent = vol.value; };
    vol.onchange = () => { S.settings.volume = +vol.value; store.saveSettings(S.settings); S.robot.setVolume(+vol.value).catch(() => {}); };
  }
  if (S.robot.connected && !S.robot.info.firmware) S.robot.refreshInfo().catch(() => {});
};
Object.assign(ACTIONS, {
  'r-scan': async () => {
    toast('Scansione…', 1500);
    try {
      const r = await S.robot.scan();
      const box = $app.querySelector('[data-x=scanres]');
      if (!box) return;
      box.innerHTML = `<div class="eyebrow">Ultima scansione</div><div class="board-wrap" style="max-width:320px;margin:0 auto" data-x="mini"></div><div class="tiny dim center mt" style="font-family:var(--mono);-webkit-user-select:all;user-select:all">${esc(r.placement)}</div>`;
      new Board(box.querySelector('[data-x=mini]')).set({ fen: r.placement + ' w - - 0 1', coords: true });
    } catch (e) { toast('Scansione non riuscita'); }
  },
  'r-battery': () => S.robot.request('get battery', 'battery').then((b) => toast(`Batteria ${b.volts.toFixed(1)} V · ${b.percent}%${b.charging ? ' · in carica' : ''}`)).catch(() => toast('Nessuna risposta')),
  'r-reset': () => S.robot.forceReset().catch((e) => toast(e.message)),
  'r-fold': () => S.robot.forceFold().catch((e) => toast(e.message)),
  'r-hello': () => S.robot.display('Ciao!').catch((e) => toast(e.message)),
  'r-audio': () => S.robot.audio('check').catch((e) => toast(e.message)),
  'copy-log': () => { navigator.clipboard?.writeText(logLines.join('\n')); toast('Registro copiato'); },
});

// ------------------------------------------------------------------ arrange pieces
// The robot scans the board and moves every piece back to the starting position,
// using forced moves onto empty squares only, in physical coordinates (flip off:
// the robot's side is rank 8). Safety rules:
//  - several scans are combined; a piece seen in any scan counts as present, so a
//    doubtful square is never used as a destination;
//  - the user can correct what the camera read (tap a square) before anything moves;
//  - every move is checked "arm idle" before the next one;
//  - the final position is re-scanned and corrected (max 3 extra rounds).
const arrangeState = { side: 'w', running: false, cancel: false, patches: {} };
ACTIONS.arrange = () => arrangeBoard();
S.arrange = arrangeState; // for diagnostics/tests

const PIECE_SYMS = ['K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p'];
const symToPiece = (c) => ({ type: c.toLowerCase(), color: c === c.toUpperCase() ? 'w' : 'b' });
const sqI = (sq) => (8 - +sq[1]) * 8 + 'abcdefgh'.indexOf(sq[0]);
function setSquare(placement, sq, sym) {
  const a = expandP(placement);
  a[sqI(sq)] = sym;
  return compressP(a);
}

function arrangeTarget(side) {
  // user plays white: white on the user's side (rank 1). User plays black: the
  // robot plays white from its own side, so physically the position is rotated.
  return side === 'w' ? START_PLACEMENT : rotate180(START_PLACEMENT);
}

async function arrangeBoard() {
  if (!S.robot.connected) { toast('Collega prima il robot'); return; }
  if (S.session && !S.session.result) { toast('Finisci o abbandona la partita in corso prima di riordinare.'); return; }
  if (arrangeState.running) return;
  arrangeState.patches = {};
  openSheet(`<h2>Rimetti a posto i pezzi</h2>
    <p>Lascia tutti i 32 pezzi <b>sulla scacchiera</b>, dove capita. Il robot li legge con la telecamera e li rimette nella posizione iniziale.</p>
    <div class="small muted mb">Con quale colore giocherai?</div>
    <div class="seg mb">${[['w', 'Bianco (dalla mia parte)'], ['b', 'Nero']].map(([v, l]) => `<button class="${arrangeState.side === v ? 'on' : ''}" data-side="${v}">${l}</button>`).join('')}</div>
    <p class="tiny dim">Le due donne di riserva per la promozione restano sui cerchi Q e B accanto alla scacchiera: non metterle sulla scacchiera. I pezzi catturati che il robot ha messo fuori vanno rimessi tu su una casa libera qualsiasi.</p>
    <button class="btn primary block mt" data-x="go">${I.scan} Leggi la scacchiera</button>`,
  (el) => {
    el.querySelectorAll('[data-side]').forEach((b) => (b.onclick = () => { arrangeState.side = b.dataset.side; el.querySelectorAll('[data-side]').forEach((x) => x.classList.toggle('on', x === b)); }));
    el.querySelector('[data-x=go]').onclick = () => arrangeScanAndPlan();
  });
}

function arrangeProgressSheet(title, text, { cancel = false } = {}) {
  const b = openSheet(`<h2>${esc(title)}</h2><p data-x="txt">${text}</p><div class="board-wrap" style="max-width:300px;margin:0 auto 14px" data-x="mini"></div>
    <div class="progress mb" data-x="barw" style="display:none"><i data-x="bar" style="width:0%"></i></div>
    ${cancel ? '<button class="btn danger block" data-x="cancel">Ferma</button>' : ''}`,
  (el) => { const c = el.querySelector('[data-x=cancel]'); if (c) c.onclick = () => { arrangeState.cancel = true; c.disabled = true; c.textContent = 'Mi fermo dopo questo pezzo…'; }; },
  { dismissable: false });
  const mini = new Board(b.querySelector('[data-x=mini]'));
  return { el: b, mini };
}

// Consensus scan in physical coordinates, with the user's corrections applied.
async function arrangeScan(expected = null) {
  await S.robot.send('set flip board off');
  await sleep(200);
  const r = await S.robot.scanConsensus({ min: 2, max: 3 });
  const placement = applyPatches(r.placement, arrangeState.patches, expected);
  if (r.uncertain.length) log('arrange', 'uncertain squares', r.uncertain.join(','));
  return { placement, uncertain: r.uncertain };
}

async function arrangeScanAndPlan(prev = null) {
  const target = arrangeTarget(arrangeState.side);
  let current, uncertain = [];
  if (prev) ({ placement: current, uncertain } = prev);
  else {
    arrangeProgressSheet('Lettura della scacchiera…', 'Il robot guarda la scacchiera due o tre volte per essere sicuro.');
    try { ({ placement: current, uncertain } = await arrangeScan()); } catch { closeSheet(); toast('Il robot non ha risposto alla scansione. Riprova.'); return; }
  }
  const plan = planArrangement(current, target);
  if (!plan.ok) return arrangeFixSheet(current, uncertain, plan);
  if (!plan.moves.length) { closeSheet(); toast('I pezzi sono già nella posizione iniziale ✓'); S.robot.display('PRONTO').catch(() => {}); return; }
  const minutes = Math.max(1, Math.round((plan.moves.length * 12) / 60));
  const b = openSheet(`<h2>Pronto a riordinare</h2>
    <p>Il robot farà <b>${plan.moves.length} spostamenti</b> (circa ${minutes} minut${minutes === 1 ? 'o' : 'i'}). Le case in rosso sono quelle da sistemare. <b>Non toccare i pezzi</b> mentre il braccio lavora.</p>
    <div class="board-wrap" style="max-width:300px;margin:0 auto 8px" data-x="mini"></div>
    <p class="tiny dim center" style="margin:0 0 12px">È questa la tua scacchiera? Se il robot ha letto male un pezzo, tocca “Correggi”.</p>
    <div class="btn-row"><button class="btn" data-x="fix">Correggi</button><button class="btn primary" data-x="start">Inizia</button></div>`,
  (el) => {
    el.querySelector('[data-x=fix]').onclick = () => arrangeFixSheet(current, uncertain, plan, true);
    el.querySelector('[data-x=start]').onclick = () => arrangeRun(target, current);
  });
  new Board(b.querySelector('[data-x=mini]')).set({ fen: current + ' w - - 0 1', coords: true, bad: diffSquares(current, target) });
}

// Let the user correct the camera: tap a square, choose what is really there.
function arrangeFixSheet(current, uncertain, plan, voluntary = false) {
  const expectedCounts = countPiecesP(expandP(START_PLACEMENT));
  const info = misreadCandidates(current, expectedCounts, uncertain, arrangeTarget(arrangeState.side));
  const miss = Object.entries(plan.missing || {}).map(([k, n]) => describePiece(k, n));
  const extra = Object.entries(plan.extra || {}).map(([k, n]) => describePiece(k, n));
  const nMiss = Object.values(plan.missing || {}).reduce((a, b) => a + b, 0);
  const quick = info.candidates.slice(0, 3).map((c, i) =>
    `<button class="btn sm" data-q="${i}">${c.sq} è ${esc(pieceIndef(c.likely))}?</button>`).join('');
  const b = openSheet(`<h2>${voluntary ? 'Correggi la lettura' : 'Controlliamo insieme'}</h2>
    ${miss.length ? `<p><b>Il robot non vede:</b> ${esc(miss.join(', '))}.</p>` : ''}
    ${extra.length ? `<p><b>Il robot vede in più:</b> ${esc(extra.join(', '))}.</p>` : ''}
    ${!voluntary && miss.length && !extra.length ? `<p class="small muted">Se ${nMiss === 1 ? 'il pezzo è' : 'i pezzi sono'} fuori dalla scacchiera, ${nMiss === 1 ? 'mettilo' : 'mettili'} su una casa libera e tocca “Rileggi”. Se invece ${nMiss === 1 ? 'è' : 'sono'} già sulla scacchiera, <b>tocca la casa</b> e scegli il pezzo giusto.</p>` : ''}
    ${extra.length ? '<p class="small muted">Le donne di riserva devono stare sui cerchi Q e B, fuori dalla scacchiera. Se il robot ha letto male un pezzo, tocca la casa e scegli quello giusto.</p>' : ''}
    ${voluntary ? '<p class="small muted">Tocca una casa per dire al robot cosa c’è davvero.</p>' : ''}
    ${quick ? `<div class="chips mb">${quick}</div>` : ''}
    <div class="board-wrap" style="max-width:320px;margin:0 auto 14px" data-x="mini"></div>
    <div class="btn-row"><button class="btn" data-x="rescan">${I.scan} Rileggi</button><button class="btn primary" data-x="ok">Continua</button></div>`,
  (el) => {
    el.querySelector('[data-x=rescan]').onclick = () => arrangeScanAndPlan();
    el.querySelector('[data-x=ok]').onclick = () => arrangeScanAndPlan({ placement: current, uncertain });
    el.querySelectorAll('[data-q]').forEach((x) => (x.onclick = () => {
      const c = info.candidates[+x.dataset.q];
      arrangeCorrect(current, c.sq, c.likely, uncertain);
    }));
  });
  const mini = new Board(b.querySelector('[data-x=mini]'), {
    onSquare: (sq) => choosePieceFor(sq, current).then((sym) => { if (sym != null) arrangeCorrect(current, sq, sym, uncertain); }),
  });
  mini.set({ fen: current + ' w - - 0 1', coords: true, bad: [...new Set([...info.candidates.map((c) => c.sq), ...uncertain])] });
}

function arrangeCorrect(current, sq, sym, uncertain) {
  const readAs = expandP(current)[sqI(sq)];
  arrangeState.patches[sq] = { real: sym, readAs };
  log('arrange', 'user correction', sq, readAs, '->', sym);
  const fixed = setSquare(current, sq, sym);
  const plan = planArrangement(fixed, arrangeTarget(arrangeState.side));
  if (plan.ok) arrangeScanAndPlan({ placement: fixed, uncertain });
  else arrangeFixSheet(fixed, uncertain, plan);
}

function choosePieceFor(sq, current) {
  return new Promise((res) => {
    let done = false;
    const cur = expandP(current)[sqI(sq)];
    openSheet(`<h2>Cosa c’è in ${sq}?</h2><p class="small">Il robot legge: <b>${cur === '.' ? 'casa vuota' : esc(pieceWithArticle(cur))}</b></p>
      <div class="promo" style="grid-template-columns:repeat(6,1fr);gap:8px">${PIECE_SYMS.map((c) => `<button data-p="${c}" style="background-image:url(${pieceUrl(symToPiece(c))})"></button>`).join('')}</div>
      <button class="btn block mt" data-p=".">Casa vuota</button>`,
    (el) => el.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => { done = true; res(b.dataset.p); })),
    { onClose: () => { if (!done) res(null); } });
  });
}

async function arrangeRun(target, startPlacement) {
  arrangeState.running = true;
  arrangeState.cancel = false;
  keepAwake(true);
  const ui = arrangeProgressSheet('Riordino in corso', 'Preparazione…', { cancel: true });
  const q = (k) => ui.el.querySelector(`[data-x=${k}]`);
  q('barw').style.display = '';
  let done = false, rounds = 0, totalDone = 0;
  let current = startPlacement;
  try {
    // battery: a full reset is ~30 moves
    const bat = await S.robot.request('get battery', 'battery', 3000).catch(() => null);
    if (bat && bat.percent < 15 && !bat.charging) throw new Error(`batteria al ${bat.percent}%: metti il robot in carica e riprova`);
    await S.robot.send('set flip board off');
    while (!done && rounds < 4 && !arrangeState.cancel) {
      rounds++;
      const plan = planArrangement(current, target);
      if (!plan.ok) { closeSheet(); arrangeState.running = false; keepAwake(false); return arrangeScanAndPlan(); }
      if (!plan.moves.length) { done = true; break; }
      let pos = current;
      for (let i = 0; i < plan.moves.length; i++) {
        if (arrangeState.cancel) break;
        if (!S.robot.connected) throw new Error('connessione con il robot persa');
        const m = plan.moves[i];
        q('txt').textContent = `${rounds > 1 ? 'Correzione · ' : ''}Sposto ${pieceWithArticle(m.piece)} da ${m.from} a ${m.to} (${i + 1}/${plan.moves.length})`;
        q('bar').style.width = `${Math.round((i / plan.moves.length) * 100)}%`;
        ui.mini.set({ fen: pos + ' w - - 0 1', coords: true, lastMove: { from: m.from, to: m.to }, bad: diffSquares(pos, target) });
        await S.robot.forceMove(m.from, m.to, m.piece);
        const st = await S.robot.waitIdle(60000);
        if (!st) throw new Error('il braccio non ha finito lo spostamento entro un minuto');
        pos = applyMovePlacement(pos, m); // where the pieces should be now
        totalDone++;
      }
      q('bar').style.width = '100%';
      if (arrangeState.cancel) break;
      q('txt').textContent = 'Controllo finale…';
      // corrections stay valid only where the board did not change
      const scan = await arrangeScan(pos);
      current = scan.placement;
      ui.mini.set({ fen: current + ' w - - 0 1', coords: true, bad: diffSquares(current, target) });
      done = current === target;
      if (!done) {
        log('arrange', 'after round', rounds, 'diff', diffSquares(current, target).join(','));
        // If the camera only disagrees on squares we did not expect to change and the
        // piece count is incomplete, it is probably a misread: ask the user instead of moving.
        if (!planArrangement(current, target).ok) break;
      }
    }
    closeSheet();
    if (done) {
      toast(`Scacchiera pronta ✓ (${totalDone} spostamenti)`, 4000);
      S.robot.display('PRONTO').catch(() => {});
    } else if (arrangeState.cancel) {
      toast('Riordino interrotto.');
    } else {
      const diff = diffSquares(current, target);
      const b = openSheet(`<h2>Controlla queste case</h2><p>Il robot ha finito, ma legge ancora una differenza in: <b>${esc(diff.join(', '))}</b>. Guarda la scacchiera: se è tutto in ordine, il robot ha solo letto male.</p>
        <div class="board-wrap" style="max-width:300px;margin:0 auto 14px" data-x="mini"></div>
        <div class="btn-row"><button class="btn" data-x="again">Correggi</button><button class="btn primary" data-x="ok">È tutto a posto</button></div>`,
      (el) => {
        el.querySelector('[data-x=ok]').onclick = () => { closeSheet(); toast('Scacchiera pronta ✓'); S.robot.display('PRONTO').catch(() => {}); };
        el.querySelector('[data-x=again]').onclick = () => arrangeFixSheet(current, [], planArrangement(current, target), true);
      });
      new Board(b.querySelector('[data-x=mini]')).set({ fen: current + ' w - - 0 1', coords: true, bad: diff });
    }
  } catch (e) {
    closeSheet();
    openSheet(`<h2>Riordino interrotto</h2><p>${esc(e.message.charAt(0).toUpperCase() + e.message.slice(1))}.</p><p class="small muted">Puoi riprendere quando vuoi: il robot rileggerà la scacchiera e continuerà da dove si trova.</p>
      <div class="btn-row"><button class="btn" data-x="close">Chiudi</button><button class="btn primary" data-x="retry">Riprendi</button></div>`,
    (el) => { el.querySelector('[data-x=close]').onclick = () => closeSheet(); el.querySelector('[data-x=retry]').onclick = () => { closeSheet(); if (S.robot.connected) arrangeScanAndPlan(); else connectRobot(); }; });
    log('arrange', 'error', e.message);
  } finally {
    arrangeState.running = false;
    keepAwake(false);
  }
}

function applyMovePlacement(placement, m) {
  const a = expandP(placement);
  a[sqI(m.to)] = a[sqI(m.from)];
  a[sqI(m.from)] = '.';
  return compressP(a);
}

// ------------------------------------------------------------------ settings
SCREENS.settings = () => {
  const s = S.settings;
  const tg = (k) => `<button class="toggle ${s[k] ? 'on' : ''}" data-act="set-toggle" data-arg="${k}"></button>`;
  return `<button class="back" data-act="back">${I.back} Indietro</button>
  <div class="top"><div><h1>Impostazioni</h1></div></div>
  <div class="card"><label class="field" style="margin-top:0"><span>Nome del giocatore attivo</span><input class="input" data-x="pname" value="${esc(s.playerName)}" maxlength="20"></label></div>
  <div class="eyebrow">Avversari</div>
  <div class="card"><div class="small muted mb">Tempo di riflessione degli avversari</div>
    <div class="seg">${[[0, 'Istantaneo'], [0.5, 'Rapido'], [1, 'Naturale'], [1.6, 'Riflessivo']].map(([v, l]) => `<button class="${s.thinkSpeed === v ? 'on' : ''}" data-act="set-speed" data-arg="${v}">${l}</button>`).join('')}</div></div>
  <div class="eyebrow">Gioco</div>
  <div class="card">
    <div class="list-item"><div class="grow"><b>Coordinate sulla scacchiera</b></div>${tg('showCoords')}</div>
    <div class="list-item"><div class="grow"><b>Suoni</b></div>${tg('sounds')}</div>
    <div class="list-item"><div class="grow"><b>Verifica mosse del robot</b><div class="small muted">Dopo ogni mossa il robot riscansiona per confermare che il pezzo sia al posto giusto (più lento).</div></div>${tg('verifyRobotMoves')}</div>
  </div>
  <div class="eyebrow">Dati</div>
  <div class="card">
    <div class="small muted mb">I giocatori, i loro livelli, le partite e la memoria degli allievi restano solo su questo telefono. Il backup li salva tutti: fallo ogni tanto.</div>
    <div class="btn-row"><button class="btn sm" data-act="export">Esporta backup</button><label class="btn sm">Importa<input type="file" accept="application/json,.json" data-x="import" hidden></label></div>
    <button class="btn sm ghost block mt" data-act="reset-elo">Azzera il mio livello</button>
  </div>
  <div class="eyebrow">Informazioni</div>
  <div class="card small muted" style="line-height:1.55">Cynus Companion ${APP_VERSION}. Motore: Stockfish 17.1 (GPLv3, sorgente su <a href="https://github.com/nmrugg/stockfish.js" target="_blank" rel="noopener">github.com/nmrugg/stockfish.js</a>). Regole: chess.js (BSD-2). Pezzi: “cburnett” (CC BY-SA 3.0). Protocollo robot: Manya Cynus BLE v3.9. App non ufficiale, non affiliata a Manya, Lichess o Chess.com.</div>`;
};
AFTER.settings = () => {
  const n = $app.querySelector('[data-x=pname]');
  n.onchange = () => { store.renameProfile(store.activeProfileId(), n.value); S.settings = store.settings(); toast('Nome salvato'); };
  $app.querySelector('[data-x=import]').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { const n = await store.importAll(await f.text()); await loadProfile(store.activeProfileId() || store.profiles()[0]?.id); toast(`Backup importato (${n} giocator${n === 1 ? 'e' : 'i'})`); render(); } catch (er) { toast('Import non riuscito: ' + er.message); }
  };
};
Object.assign(ACTIONS, {
  'set-toggle': (k) => { S.settings[k] = !S.settings[k]; store.saveSettings(S.settings); render(); },
  'set-speed': (v) => { S.settings.thinkSpeed = +v; store.saveSettings(S.settings); render(); },
  export: async () => {
    const blob = new Blob([await store.exportAll()], { type: 'application/json' });
    const name = `cynus-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: 'Backup Cynus' }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  },
  'reset-elo': async () => {
    if (await confirmBox('Azzerare il tuo livello?', `La stima tornerà a ${S.settings.startElo || 800} e la cronologia del livello verrà cancellata. Le partite restano salvate.`, 'Azzera', true)) {
      S.settings.userElo = S.settings.startElo || 800; S.settings.userGames = 0; S.settings.rd = 250; store.saveSettings(S.settings);
      await store.set(`rating:${store.activeProfileId()}`, []); render();
    }
  },
});

SCREENS.history = () => `<button class="back" data-act="back">${I.back} Indietro</button>
  <div class="top"><div><h1>Partite</h1><div class="sub">${S.games.length} partite salvate</div></div></div>
  ${S.games.length ? `<div class="card">${S.games.map((g, i) => gameRow(g, `<button class="icon-btn" style="width:34px;height:34px" data-act="copy-pgn" data-arg="${i}">${I.copy}</button>`)).join('')}</div>` : '<div class="card muted">Nessuna partita ancora.</div>'}`;
ACTIONS['copy-pgn'] = (i) => { navigator.clipboard?.writeText(S.games[+i].pgn); toast('PGN copiato'); };


// ------------------------------------------------------------------ players (profiles)
// Every player has their own level, rating history, games, pupil and Lichess account.
async function loadProfile(id) {
  if (!id) return;
  store.setActiveProfile(id);
  S.settings = store.settings();
  S.pupil = (await store.loadPupil().catch(() => null)) || null;
  if (!S.pupil || !S.pupil.createdAt) { S.pupil = newPupil(); await store.savePupil(S.pupil).catch(() => {}); }
  S.games = await store.games().catch(() => []);
  S.ratingHist = await store.ratingHistory().catch(() => []);
  S.lichess.reloadProfile();
}
function sessionRunning() { return !!(S.session && !S.session.result); }

SCREENS.welcome = (mode) => {
  const first = !store.profiles().length;
  return `${first ? '' : `<button class="back" data-act="back">${I.back} Indietro</button>`}
  <div class="top"><div><h1>${first ? 'Benvenuto' : 'Nuovo giocatore'}</h1><div class="sub">${first ? 'Crea il tuo profilo: l’app impara il tuo livello partita dopo partita.' : 'Ogni giocatore ha il suo livello, le sue partite e il suo allievo.'}</div></div></div>
  <div class="card"><label class="field" style="margin-top:0"><span>Come ti chiami?</span><input class="input" data-x="wname" maxlength="20" placeholder="Nome" autocomplete="off"></label>
  <div class="field"><span>Quanto sei forte, più o meno?</span>
  <div class="level-pick">${store.LEVELS.map((l, i) => `<button class="list-item tap ${i === 1 ? 'on' : ''}" data-lv="${l.elo}"><div class="grow" style="text-align:left"><b>${esc(l.label)}</b><div class="tiny muted">si parte da ${l.elo}</div></div><span class="radio"></span></button>`).join('')}</div></div>
  <div class="small muted">Non serve essere precisi: dopo poche partite l’app capisce da sola il tuo vero livello e sceglie avversari adatti a te.</div>
  <button class="btn primary block mt" style="height:54px" data-x="wgo">${first ? 'Inizia' : 'Crea giocatore'}</button></div>`;
};
AFTER.welcome = () => {
  const root = $app;
  let elo = store.LEVELS[1].elo;
  root.querySelectorAll('[data-lv]').forEach((b) => (b.onclick = () => { elo = +b.dataset.lv; root.querySelectorAll('[data-lv]').forEach((x) => x.classList.toggle('on', x === b)); }));
  const nameEl = root.querySelector('[data-x=wname]');
  root.querySelector('[data-x=wgo]').onclick = async () => {
    const name = nameEl.value.trim();
    if (!name) { nameEl.focus(); toast('Scrivi il nome del giocatore'); return; }
    if (store.profiles().some((p) => p.name.toLowerCase() === name.toLowerCase())) { toast('Esiste già un giocatore con questo nome'); return; }
    const id = store.createProfile(name, elo);
    await loadProfile(id);
    toast(`Ciao ${name}!`);
    location.hash = 'home';
    render();
  };
};

ACTIONS.profiles = () => {
  const list = store.profiles(), cur = store.activeProfileId();
  openSheet(`<h2>Chi gioca?</h2>
    <div class="card" style="padding:4px 12px">${list.map((p) => {
      const st = store.settingsOf(p.id);
      return `<div class="list-item">${avatar(p.name, p.color, 'sm')}<button class="grow tap plain" style="text-align:left" data-pick="${p.id}"><b>${esc(p.name)}</b>${p.id === cur ? ' <span class="chip on" style="padding:2px 8px">attivo</span>' : ''}<div class="tiny muted">Livello ${st.userElo} · ${st.userGames} partite valutate</div></button>
        <button class="icon-btn" style="width:34px;height:34px" data-del="${p.id}" aria-label="Elimina">${I.trash || '×'}</button></div>`;
    }).join('')}</div>
    <button class="btn block mt" data-x="add">${I.plus || '+'} Aggiungi giocatore</button>`,
  (el) => {
    el.querySelectorAll('[data-pick]').forEach((b) => (b.onclick = async () => {
      const id = b.dataset.pick;
      if (id === cur) { closeSheet(); return; }
      if (sessionRunning()) { toast('Finisci o abbandona prima la partita in corso'); return; }
      closeSheet(); await loadProfile(id); toast(`Ora gioca ${store.activeProfile().name}`); go('home'); render();
    }));
    el.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
      const p = list.find((x) => x.id === b.dataset.del);
      if (p.id === cur && sessionRunning()) { toast('Finisci prima la partita in corso'); return; }
      closeSheet();
      if (!(await confirmBox(`Eliminare ${p.name}?`, 'Verranno cancellati il suo livello, le sue partite e il suo allievo. Non si può annullare (fai prima un backup dalle impostazioni).', 'Elimina', true))) return;
      await store.deleteProfile(p.id);
      const next = store.profiles()[0];
      if (p.id === cur) { if (next) await loadProfile(next.id); }
      go('home'); render();
    }));
    el.querySelector('[data-x=add]').onclick = () => {
      if (sessionRunning()) { toast('Finisci prima la partita in corso'); return; }
      closeSheet(); go('welcome/new');
    };
  });
};

// ------------------------------------------------------------------ my level
function levelConfidence(s) {
  if (!s.userGames) return 'Stima iniziale — gioca per calibrarla';
  const pm = Math.round(1.96 * (s.rd || 250) / 10) * 10;
  return `±${pm} · ${s.userGames} partit${s.userGames === 1 ? 'a' : 'e'} valutat${s.userGames === 1 ? 'a' : 'e'}`;
}
function recentTrend(n = 10) {
  const h = (S.ratingHist || []).filter((x) => !x.unrated);
  if (h.length < 2) return null;
  const tail = h.slice(-n);
  const before = h.length > n ? h[h.length - n - 1].elo : tail[0].elo - (tail[0].delta || 0);
  return { delta: tail[tail.length - 1].elo - before, games: tail.length };
}
function trendBadge() {
  const t = recentTrend();
  if (!t || Math.abs(t.delta) < 1) return '';
  const up = t.delta > 0;
  return `<span class="small" style="color:${up ? 'var(--green)' : 'var(--red)'};font-weight:600">${up ? '▲' : '▼'} ${Math.abs(t.delta)}</span>`;
}
function lineChart(vals, color = '#5fdc8a') {
  if (vals.length < 2) return '';
  const w = 300, h = 90, min = Math.min(...vals) - 15, max = Math.max(...vals) + 15;
  const pts = vals.map((v, i) => [(i / (vals.length - 1)) * w, h - ((v - min) / (max - min)) * h]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const gid = 'g' + color.replace('#', '');
  return `<svg class="spark mt" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><defs><linearGradient id="${gid}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".3"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    <path d="${d} L${w},${h} L0,${h} Z" fill="url(#${gid})"/><path d="${d}" fill="none" stroke="${color}" stroke-width="2.2" vector-effect="non-scaling-stroke"/></svg>`;
}
SCREENS.level = () => {
  const s = S.settings, h = S.ratingHist || [];
  const rated = h.filter((x) => !x.unrated);
  const elos = [s.startElo || (rated[0] ? rated[0].elo - rated[0].delta : s.userElo), ...rated.map((x) => x.elo)];
  const acc = h.filter((x) => x.accuracy != null);
  const w = rated.filter((x) => x.score === 1).length, d = rated.filter((x) => x.score === 0.5).length, l = rated.filter((x) => x.score === 0).length;
  const t = recentTrend();
  const accAvg = (arr) => arr.length ? Math.round(arr.reduce((a, x) => a + x.accuracy, 0) / arr.length) : null;
  const accNow = accAvg(acc.slice(-5)), accPrev = accAvg(acc.slice(-10, -5));
  let verdict;
  if (!rated.length) verdict = 'Gioca qualche partita contro i giocatori o l’allievo: dopo ognuna il tuo livello viene aggiornato e gli avversari si adattano a te.';
  else if (rated.length < 5) verdict = `Ancora poche partite per un giudizio sicuro: il livello si muove molto all’inizio e si stabilizza dopo una decina di partite.`;
  else if (t && t.delta >= 25) verdict = `Stai migliorando: +${t.delta} nelle ultime ${t.games} partite. Gli avversari diventano un po’ più forti con te.`;
  else if (t && t.delta <= -25) verdict = `Periodo difficile: ${t.delta} nelle ultime ${t.games} partite. Gli avversari si sono abbassati al tuo livello attuale: ritroverai il ritmo.`;
  else verdict = 'Livello stabile nelle ultime partite.';
  if (accNow != null && accPrev != null && Math.abs(accNow - accPrev) >= 3) verdict += accNow > accPrev ? ` La precisione delle tue mosse è salita (${accPrev}% → ${accNow}%).` : ` La precisione delle tue mosse è scesa (${accPrev}% → ${accNow}%).`;
  return `<button class="back" data-act="back">${I.back} Indietro</button>
  <div class="top"><div><h1>Il mio livello</h1><div class="sub">${esc(s.playerName)}</div></div></div>
  <div class="card"><div class="row" style="gap:12px;align-items:baseline"><span class="serif" style="font-size:46px;font-weight:600">${s.userElo}</span>${trendBadge()}</div>
    <div class="small muted">${levelConfidence(s)}</div>
    ${lineChart(elos.slice(-60))}
    <p class="small" style="margin:12px 0 0">${esc(verdict)}</p></div>
  <div class="grid3 mt">
    <div class="card stat"><div class="serif" style="font-size:26px;color:var(--green)">${w}</div><div class="tiny muted">vinte</div></div>
    <div class="card stat"><div class="serif" style="font-size:26px;color:var(--gold)">${d}</div><div class="tiny muted">patte</div></div>
    <div class="card stat"><div class="serif" style="font-size:26px;color:var(--red)">${l}</div><div class="tiny muted">perse</div></div>
  </div>
  ${acc.length ? `<div class="eyebrow">Precisione</div><div class="card"><div class="row"><div class="grow"><b>${accNow}%</b> <span class="small muted">media ultime ${Math.min(5, acc.length)} partite</span></div></div>${lineChart(acc.slice(-40).map((x) => x.accuracy), '#7fb3ff')}<div class="tiny muted mt">Errori gravi nelle ultime partite: ${acc.slice(-5).map((x) => x.blunders ?? '–').join(' · ')}</div></div>` : ''}
  <div class="eyebrow">Avversari</div>
  <div class="card row"><div class="grow"><b>Adatta gli avversari al mio livello</b><div class="small muted">I giocatori offline giocano a circa ${adaptiveElo()}, ognuno con il suo stile.</div></div>
    <button class="toggle ${s.adaptive ? 'on' : ''}" data-act="toggle-adaptive"></button></div>
  <button class="btn primary block mt" style="height:54px" data-act="quick-match">${I.play} Partita al mio livello</button>
  ${rated.length ? `<div class="eyebrow">Ultime variazioni</div><div class="card">${rated.slice(-8).reverse().map((x) => `<div class="list-item"><div class="grow"><b>${esc(x.opp)}</b> <span class="elo">${x.oppElo}</span><div class="tiny muted">${new Date(x.t).toLocaleDateString('it-IT')}${x.accuracy != null ? ` · precisione ${x.accuracy}%` : ''}</div></div><b style="color:${x.delta > 0 ? 'var(--green)' : x.delta < 0 ? 'var(--red)' : 'var(--muted)'}">${x.delta > 0 ? '+' : ''}${x.delta}</b></div>`).join('')}</div>` : ''}`;
};

// ------------------------------------------------------------------ boot
async function boot() {
  try { await store.migrateLegacy(); } catch (e) { log('store', 'migration failed', e.message); }
  let id = store.activeProfileId();
  if (!store.profiles().some((p) => p.id === id)) id = store.profiles()[0]?.id || null;
  if (id) await loadProfile(id);
  else { S.pupil = newPupil(); S.games = []; S.ratingHist = []; }
  store.persist();
  if (id) {
    try {
      if (await S.lichess.handleRedirect()) { toast('Accesso a Lichess effettuato'); location.hash = 'online'; }
    } catch (e) { toast(e.message); }
  }
  render();
  // warm up the engine in the background so the first move is fast
  setTimeout(() => eng().ready.catch((e) => log('engine', 'failed', e.message)), 800);
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    // when a new version is deployed, reload once so the phone runs the latest code
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !S.session) location.reload(); });
    navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => {});
  }
}
window.addEventListener('error', (e) => log('error', e.message));
window.addEventListener('unhandledrejection', (e) => log('error', String(e.reason?.message || e.reason)));
boot();

// expose for debugging in the console
window.__cynus = S;
window.__cynusLog = logLines;
window.__openLichess = (id) => openLichessGame(id);
window.__closeSheet = () => closeSheet();
