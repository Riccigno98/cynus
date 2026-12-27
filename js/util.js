export class Emitter {
  constructor() { this._h = {}; }
  on(ev, fn) { (this._h[ev] ||= []).push(fn); return () => this.off(ev, fn); }
  off(ev, fn) { this._h[ev] = (this._h[ev] || []).filter((f) => f !== fn); }
  emit(ev, ...a) {
    for (const f of [...(this._h[ev] || [])]) {
      try { f(...a); } catch (e) { console.error(ev, e); }
    }
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LOG_MAX = 600;
export const logLines = [];
const logListeners = new Set();
export function log(tag, ...parts) {
  const t = new Date();
  const ts = t.toTimeString().slice(0, 8);
  const line = `${ts} [${tag}] ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`;
  logLines.push(line);
  if (logLines.length > LOG_MAX) logLines.shift();
  for (const l of logListeners) l(line);
  if (typeof console !== 'undefined') console.debug(line);
}
export function onLog(fn) { logListeners.add(fn); return () => logListeners.delete(fn); }

// Seedable RNG for reproducible tests; Math.random by default.
let rng = Math.random;
export function setRng(fn) { rng = fn; }
export const random = () => rng();
export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function weightedPick(items, weights) {
  let total = 0;
  for (const w of weights) total += w;
  if (!(total > 0)) return items[0];
  let r = random() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const uid = () => Date.now().toString(36) + Math.floor(random() * 1e9).toString(36);

export function fmtClock(ms) {
  if (ms == null || !isFinite(ms)) return '∞';
  ms = Math.max(0, ms);
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  if (ms < 10000) return `${m}:${String(s).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
