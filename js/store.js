// Persistence: IndexedDB key-value store (large data) + localStorage (small data).
// Everything personal is stored per player profile: settings, rating history,
// games, the pupil AI and the Lichess token.
const DB = 'cynus-companion';
let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
export async function get(key, fallback = null) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('kv').objectStore('kv').get(key);
    t.onsuccess = () => resolve(t.result === undefined ? fallback : t.result);
    t.onerror = () => reject(t.error);
  });
}
export async function set(key, value) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
export async function del(key) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('kv', 'readwrite');
    tx.objectStore('kv').delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function persist() {
  try { if (navigator.storage?.persist) return await navigator.storage.persist(); } catch {}
  return false;
}

// ------------------------------------------------------------------ profiles
const PROFILE_COLORS = ['#5fdc8a', '#7fb3ff', '#f2b84b', '#ef7d9a', '#c78bf2', '#4fd0c8', '#f28b5b', '#d9d9d9'];
const readJSON = (k, fb) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? fb; } catch { return fb; } };
const writeJSON = (k, v) => localStorage.setItem(k, JSON.stringify(v));

export function profiles() { return readJSON('profiles', []); }
export function activeProfileId() { return localStorage.getItem('activeProfile'); }
export function activeProfile() { return profiles().find((p) => p.id === activeProfileId()) || null; }
export function setActiveProfile(id) { localStorage.setItem('activeProfile', id); }

export const LEVELS = [
  { elo: 500, label: 'Ho appena imparato le regole' },
  { elo: 800, label: 'Gioco ogni tanto' },
  { elo: 1100, label: 'Gioco spesso, conosco le aperture' },
  { elo: 1400, label: 'Gioco al circolo o online' },
  { elo: 1800, label: 'Gioco tornei' },
];

export function createProfile(name, startElo = 800) {
  const list = profiles();
  const id = 'p' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
  const color = PROFILE_COLORS[list.length % PROFILE_COLORS.length];
  list.push({ id, name: name.trim().slice(0, 20) || 'Giocatore', color, createdAt: Date.now() });
  writeJSON('profiles', list);
  const s = { ...DEFAULT_SETTINGS, playerName: name.trim().slice(0, 20) || 'Giocatore', userElo: startElo, startElo, userGames: 0, rd: 250 };
  writeJSON(`settings:${id}`, s);
  return id;
}
export function renameProfile(id, name) {
  const list = profiles();
  const p = list.find((x) => x.id === id);
  if (!p) return;
  p.name = name.trim().slice(0, 20) || p.name;
  writeJSON('profiles', list);
  const s = readJSON(`settings:${id}`, null);
  if (s) { s.playerName = p.name; writeJSON(`settings:${id}`, s); }
}
export async function deleteProfile(id) {
  writeJSON('profiles', profiles().filter((p) => p.id !== id));
  localStorage.removeItem(`settings:${id}`);
  localStorage.removeItem(`lichess.token:${id}`);
  await del(`pupil:${id}`).catch(() => {});
  await del(`games:${id}`).catch(() => {});
  await del(`rating:${id}`).catch(() => {});
  if (activeProfileId() === id) localStorage.removeItem('activeProfile');
}

// One-time migration from the single-player version (1.0/1.1).
export async function migrateLegacy() {
  if (profiles().length) return;
  const legacy = readJSON('settings', null);
  const pupil = await get('pupil').catch(() => null);
  const games = await get('games').catch(() => null);
  if (!legacy && !pupil && !games) return;
  const id = createProfile(legacy?.playerName && legacy.playerName !== 'Tu' ? legacy.playerName : 'Giocatore 1', legacy?.userElo || 800);
  const s = { ...DEFAULT_SETTINGS, ...(legacy || {}), rd: legacy?.userGames > 10 ? 120 : 250 };
  writeJSON(`settings:${id}`, s);
  if (pupil) await set(`pupil:${id}`, pupil);
  if (games) await set(`games:${id}`, games);
  const tok = localStorage.getItem('lichess.token');
  if (tok) localStorage.setItem(`lichess.token:${id}`, tok);
  setActiveProfile(id);
}

// ------------------------------------------------------------------ settings (per profile)
const DEFAULT_SETTINGS = {
  playerName: 'Giocatore',
  thinkSpeed: 1,
  sounds: true,
  showCoords: true,
  volume: 70,
  verifyRobotMoves: false,
  adaptive: true, // opponents' strength follows your level
  userElo: 800,
  startElo: 800,
  userGames: 0,
  rd: 250, // rating uncertainty (Glicko-style): high at the start, shrinks with games
};
export function settings() {
  const id = activeProfileId();
  return { ...DEFAULT_SETTINGS, ...readJSON(`settings:${id}`, {}) };
}
export function settingsOf(id) { return { ...DEFAULT_SETTINGS, ...readJSON(`settings:${id}`, {}) }; }
export function saveSettings(s) { writeJSON(`settings:${activeProfileId()}`, s); }

const key = (k) => `${k}:${activeProfileId()}`;

// ------------------------------------------------------------------ rating
// Glicko-1 update for one game. Fast at first (large uncertainty), stable later.
export function rateGame(s, oppElo, score, oppRd = 80) {
  const q = Math.log(10) / 400;
  const g = 1 / Math.sqrt(1 + (3 * q * q * oppRd * oppRd) / (Math.PI * Math.PI));
  const E = 1 / (1 + Math.pow(10, (-g * (s.userElo - oppElo)) / 400));
  const d2 = 1 / (q * q * g * g * E * (1 - E));
  const rd = Math.max(60, s.rd || 350);
  const denom = 1 / (rd * rd) + 1 / d2;
  const delta = (q / denom) * g * (score - E);
  const before = s.userElo;
  s.userElo = Math.round(Math.max(100, Math.min(3000, s.userElo + delta)));
  s.rd = Math.max(60, Math.round(Math.sqrt(1 / denom)));
  s.userGames++;
  saveSettings(s);
  return s.userElo - before;
}

export async function ratingHistory() { return (await get(key('rating'), [])) || []; }
export async function pushRating(entry) {
  const h = await ratingHistory();
  h.push(entry);
  if (h.length > 2000) h.splice(0, h.length - 2000);
  await set(key('rating'), h);
  return h;
}

// ------------------------------------------------------------------ games & pupil
export async function addGame(rec) {
  const list = (await get(key('games'), [])) || [];
  list.unshift(rec);
  if (list.length > 500) list.length = 500;
  await set(key('games'), list);
}
export const games = () => get(key('games'), []);
export async function updateGame(t, patch) {
  const list = (await get(key('games'), [])) || [];
  const g = list.find((x) => x.t === t);
  if (g) { Object.assign(g, patch); await set(key('games'), list); }
}
export const loadPupil = () => get(key('pupil'), null);
export const savePupil = (p) => set(key('pupil'), p);

// ------------------------------------------------------------------ backup (all profiles)
export async function exportAll() {
  const out = { v: 2, t: Date.now(), profiles: [] };
  for (const p of profiles()) {
    out.profiles.push({
      ...p,
      settings: readJSON(`settings:${p.id}`, {}),
      pupil: await get(`pupil:${p.id}`),
      games: await get(`games:${p.id}`, []),
      rating: await get(`rating:${p.id}`, []),
    });
  }
  return JSON.stringify(out);
}
export async function importAll(json) {
  const d = JSON.parse(json);
  if (d.v === 1) {
    // old single-player backup → becomes a profile
    const id = createProfile(d.settings?.playerName || 'Importato', d.settings?.userElo || 800);
    writeJSON(`settings:${id}`, { ...DEFAULT_SETTINGS, ...(d.settings || {}) });
    if (d.pupil) await set(`pupil:${id}`, d.pupil);
    if (d.games) await set(`games:${id}`, d.games);
    return 1;
  }
  if (d.v !== 2 || !Array.isArray(d.profiles)) throw new Error('File di backup non valido');
  const list = profiles();
  for (const p of d.profiles) {
    if (!list.some((x) => x.id === p.id)) list.push({ id: p.id, name: p.name, color: p.color, createdAt: p.createdAt });
    writeJSON(`settings:${p.id}`, p.settings || {});
    if (p.pupil) await set(`pupil:${p.id}`, p.pupil);
    await set(`games:${p.id}`, p.games || []);
    await set(`rating:${p.id}`, p.rating || []);
  }
  writeJSON('profiles', list);
  return d.profiles.length;
}
