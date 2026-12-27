// Stockfish 17.1 (lite, single-threaded WASM) wrapper. One UCI job at a time.
import { log } from './util.js';

export const MATE = 30000;
export function scoreToCp(s) {
  if (s.mate != null) return s.mate > 0 ? MATE - s.mate * 100 : -MATE - s.mate * 100;
  return s.cp;
}

export class Engine {
  // transport: { post(str), onLine(fn) } — browser uses a Worker, tests use a child process.
  constructor(transport) {
    this.t = transport || Engine.workerTransport();
    this.listeners = new Set();
    this.t.onLine((line) => { for (const l of [...this.listeners]) l(line); });
    this.queue = Promise.resolve();
    this.ready = this._init();
  }

  static workerTransport(url = new URL('./vendor/stockfish/sf.js', import.meta.url).href) {
    const w = new Worker(url);
    let cb = () => {};
    w.onmessage = (e) => cb(String(e.data));
    w.onerror = (e) => log('engine', 'worker error', e.message || '');
    return { post: (s) => w.postMessage(s), onLine: (fn) => (cb = fn), terminate: () => w.terminate() };
  }

  _waitFor(pred, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => { this.listeners.delete(fn); reject(new Error('ENGINE_TIMEOUT')); }, timeoutMs);
      const fn = (line) => {
        if (pred(line)) { clearTimeout(to); this.listeners.delete(fn); resolve(line); }
      };
      this.listeners.add(fn);
    });
  }

  async _init() {
    const ok = this._waitFor((l) => l === 'uciok', 30000);
    this.t.post('uci');
    await ok;
    this.t.post('setoption name Hash value 32');
    await this._isReady();
    log('engine', 'ready');
  }

  async _isReady() {
    const p = this._waitFor((l) => l === 'readyok', 30000);
    this.t.post('isready');
    await p;
  }

  newGame() {
    return this._enqueue(async () => { this.t.post('ucinewgame'); await this._isReady(); });
  }

  _enqueue(job) {
    const r = this.queue.then(() => this.ready).then(job);
    this.queue = r.catch(() => {});
    return r;
  }

  /**
   * Analyse a position. Returns lines sorted best-first:
   * [{ move: 'e2e4', cp, mate, score, pv: [...] }] — scores from side-to-move view.
   */
  analyse(fen, { depth = 10, multipv = 1, movetime = null, nodes = null } = {}) {
    return this._enqueue(async () => {
      const lines = new Map();
      let lastDepthSeen = 0;
      const collect = (line) => {
        if (!line.startsWith('info ') || !line.includes(' pv ')) return;
        const m = line.match(/ depth (\d+).* multipv (\d+) score (cp|mate) (-?\d+).* pv (.+)$/);
        if (!m) return;
        const d = +m[1], k = +m[2];
        lastDepthSeen = Math.max(lastDepthSeen, d);
        const s = m[3] === 'cp' ? { cp: +m[4], mate: null } : { cp: null, mate: +m[4] };
        const pv = m[5].trim().split(/\s+/);
        lines.set(k, { move: pv[0], ...s, score: scoreToCp(s), pv, depth: d });
      };
      this.listeners.add(collect);
      try {
        this.t.post(`setoption name MultiPV value ${Math.max(1, Math.min(multipv, 256))}`);
        await this._isReady();
        this.t.post(`position fen ${fen}`);
        const done = this._waitFor((l) => l.startsWith('bestmove'), 120000);
        let go = 'go';
        if (nodes) go += ` nodes ${nodes}`;
        else if (movetime) go += ` movetime ${movetime}`;
        else go += ` depth ${depth}`;
        this.t.post(go);
        const best = await done;
        const out = [...lines.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
        if (!out.length) {
          const bm = best.split(' ')[1];
          if (bm && bm !== '(none)') out.push({ move: bm, cp: 0, mate: null, score: 0, pv: [bm], depth: 0 });
        }
        return out;
      } finally {
        this.listeners.delete(collect);
      }
    });
  }

  stop() { this.t.post('stop'); }
}

let shared = null;
export function getEngine() {
  if (!shared) shared = new Engine();
  return shared;
}
