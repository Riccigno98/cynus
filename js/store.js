// Persistence: IndexedDB key-value store (large data) + localStorage (settings).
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

// Ask the browser not to evict our data (pupil memory is precious).
export async function persist() {
  try { if (navigator.storage?.persist) return await navigator.storage.persist(); } catch {}
  return false;
}

const DEFAULT_SETTINGS = {
  playerName: 'Tu',
  useRobot: true,
  thinkSpeed: 1, // 0 instant … 2 slow
  sounds: true,
  showCoords: true,
  volume: 70,
  verifyRobotMoves: false,
  userElo: 800,
  userGames: 0,
};
export function settings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('settings') || '{}') }; } catch { return { ...DEFAULT_SETTINGS }; }
}
export function saveSettings(s) { localStorage.setItem('settings', JSON.stringify(s)); }

// Elo update for the user's estimated rating vs offline opponents (K adapts to experience).
export function updateUserElo(s, oppElo, score) {
  const k = s.userGames < 10 ? 60 : s.userGames < 30 ? 32 : 20;
  const exp = 1 / (1 + Math.pow(10, (oppElo - s.userElo) / 400));
  s.userElo = Math.round(Math.max(100, s.userElo + k * (score - exp)));
  s.userGames++;
  saveSettings(s);
  return s.userElo;
}

export async function addGame(rec) {
  const list = (await get('games', [])) || [];
  list.unshift(rec);
  if (list.length > 500) list.length = 500;
  await set('games', list);
}
export const games = () => get('games', []);

export async function exportAll() {
  return JSON.stringify({ v: 1, t: Date.now(), settings: settings(), pupil: await get('pupil'), games: await get('games', []) });
}
export async function importAll(json) {
  const d = JSON.parse(json);
  if (d.v !== 1) throw new Error('File di backup non valido');
  if (d.settings) saveSettings(d.settings);
  if (d.pupil) await set('pupil', d.pupil);
  if (d.games) await set('games', d.games);
}
