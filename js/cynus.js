// High-level Cynus robot controller (protocol v3.9 commands).
import { Emitter, sleep, log } from './util.js';
import { isValidPlacement } from './chessutil.js';
import { CynusBLE } from './ble.js';
import { consensus } from './vision.js';

const STATUSES = ['starting', 'scanning', 'thinking', 'waiting', 'moving', 'idling', 'sleeping', 'upgrading'];

export function parseRobotLine(line) {
  const l = line.trim();
  let m;
  if ((m = l.match(/^fen:\s*(\S+)/i))) return { type: 'fen', placement: m[1] };
  if (/^get move$/i.test(l)) return { type: 'getmove' };
  if (/^new game$/i.test(l)) return { type: 'newgame' };
  if ((m = l.match(/^battery:\s*([\d.]+)\s*V\s*([+-])?/i))) {
    const volts = +m[1];
    const percent = Math.round(Math.max(0, Math.min(1, (volts - 7.4) / 1.0)) * 100);
    return { type: 'battery', volts, charging: m[2] === '+', percent };
  }
  if ((m = l.match(/^robot is (\w+)/i))) {
    const s = m[1].toLowerCase();
    return { type: 'status', status: STATUSES.find((x) => s.startsWith(x.slice(0, 5))) || s };
  }
  if ((m = l.match(/^serial\s+(\S+)/i))) return { type: 'serial', serial: m[1] };
  if ((m = l.match(/^app version:\s*(\S+)/i))) return { type: 'version', version: m[1] };
  if ((m = l.match(/^hardware version:\s*(\S+)/i))) return { type: 'hardware', version: m[1] };
  if ((m = l.match(/^promotions:\s*(\S*)/i))) return { type: 'promotions', value: m[1] };
  if ((m = l.match(/wait minutes\D*(\d+)/i))) return { type: 'wait', minutes: +m[1] };
  return { type: 'other', text: l };
}

export class CynusRobot extends Emitter {
  constructor() {
    super();
    this.ble = new CynusBLE();
    this.name = null;
    this.lastPlacement = null;
    this.lastFenAt = 0;
    this.status = null;
    this.battery = null;
    this.info = {};
    this.setup = null; // last applied game setup, re-applied after reconnect
    this.waiters = [];
    this.ble.on('line', (l) => this._onLine(l));
    this.ble.on('connected', (n) => { this.name = n; this.emit('connection', 'connected'); });
    this.ble.on('disconnected', () => this.emit('connection', 'disconnected'));
    this.ble.on('reconnected', async () => {
      this.emit('connection', 'connected');
      if (this.setup) await this.applySetup(this.setup).catch((e) => log('robot', 'reapply failed', e.message));
      this.emit('reconnected');
    });
    this.ble.on('lost', () => this.emit('connection', 'lost'));
  }

  get connected() { return this.ble.connected; }
  static isSupported() { return CynusBLE.isSupported(); }

  async connect(opts) {
    const name = await this.ble.requestAndConnect(opts);
    await sleep(400);
    this.refreshInfo().catch(() => {});
    return name;
  }
  disconnect() { this.setup = null; this.ble.disconnect(); }

  _onLine(line) {
    const msg = parseRobotLine(line);
    for (const w of [...this.waiters]) if (w.type === msg.type) { this.waiters.splice(this.waiters.indexOf(w), 1); clearTimeout(w.to); w.resolve(msg); }
    switch (msg.type) {
      case 'fen':
        if (isValidPlacement(msg.placement)) {
          this.lastPlacement = msg.placement;
          this.lastFenAt = Date.now();
          this.emit('fen', msg.placement);
        } else log('robot', 'invalid fen from robot', msg.placement);
        break;
      case 'getmove':
        this._onGetMove();
        break;
      case 'newgame': this.emit('newgame'); break;
      case 'battery': this.battery = msg; this.emit('battery', msg); break;
      case 'status': this.status = msg.status; this.emit('status', msg.status); break;
      case 'serial': this.info.serial = msg.serial; this.emit('info', this.info); break;
      case 'version': this.info.firmware = msg.version; this.emit('info', this.info); break;
      case 'hardware': this.info.hardware = msg.version; this.emit('info', this.info); break;
      default: this.emit('message', msg);
    }
  }

  async _onGetMove() {
    // The robot sends "fen: …" then "get move". Guard against a lost/old fen line.
    let p = this.lastPlacement;
    if (!p || Date.now() - this.lastFenAt > 4000) {
      const r = await this.request('get fen', 'fen', 4000).catch(() => null);
      p = r?.placement;
    }
    if (p) this.emit('clock', p);
  }

  waitFor(type, timeout = 4000) {
    return new Promise((resolve, reject) => {
      const w = { type, resolve, to: setTimeout(() => { this.waiters.splice(this.waiters.indexOf(w), 1); reject(new Error('TIMEOUT ' + type)); }, timeout) };
      this.waiters.push(w);
    });
  }
  async request(cmd, type, timeout = 4000) {
    const p = this.waitFor(type, timeout);
    await this.send(cmd);
    return p;
  }

  send(cmd) { return this.ble.send(cmd); }

  async refreshInfo() {
    await this.request('get battery', 'battery').catch(() => {});
    await this.request('get software version', 'version').catch(() => {});
    await this.request('get hardware version', 'hardware').catch(() => {});
    await this.request('get serial number', 'serial').catch(() => {});
  }

  /**
   * setup: { robotColor: 'w'|'b', clock: null | { minutes, inc }, web: bool }
   * The robot physically sits behind rank 8 and plays black unless the board is flipped.
   */
  async applySetup(setup) {
    this.setup = setup;
    await this.send('set internal engine off');
    await this.send('set illegal move check off'); // the app validates every move itself
    await this.send(`set flip board ${setup.robotColor === 'w' ? 'on' : 'off'}`);
    await this.send(`set timer mode ${setup.web ? 'web' : 'robot'}`);
    if (setup.clock) await this.send(`set time ${setup.clock.minutes}${setup.clock.inc ? ' ' + setup.clock.inc : ''}`);
    else await this.send('set time unlimited');
  }

  async move(uci) {
    // castling: king move only; en passant: pawn move only; promotion piece lower-case
    await this.send(`move ${uci.slice(0, 4).toLowerCase()}${uci[4] ? uci[4].toLowerCase() : ''}`);
  }

  // Forced move (protocol §2.2.9): no legality checks, piece letter as in FEN
  // (upper case = white). Only ever used onto empty squares.
  async forceMove(from, to, piece) {
    await this.send(`move ${from}${to} ${piece}`);
  }

  // Poll status until the arm has finished a command.
  // Safe against the race "command sent but arm not started yet": we only accept
  // an idle status after having seen the arm busy, or after `startGrace` ms.
  async waitIdle(timeout = 90000, { startGrace = 3000 } = {}) {
    const t0 = Date.now();
    let sawBusy = false;
    await sleep(350);
    while (Date.now() - t0 < timeout) {
      const r = await this.request('get robot status', 'status', 2500).catch(() => null);
      if (r) {
        if (['moving', 'scanning', 'thinking', 'starting', 'upgrading'].includes(r.status)) sawBusy = true;
        else if (['waiting', 'idling', 'sleeping'].includes(r.status) && (sawBusy || Date.now() - t0 > startGrace)) return r.status;
      }
      if (!this.connected) return null;
      await sleep(400);
    }
    return null;
  }

  // Several scans combined: a piece seen in any scan counts (never a false "empty").
  // Stops early when two consecutive scans agree.
  async scanConsensus({ min = 2, max = 3 } = {}) {
    const scans = [];
    for (let i = 0; i < max; i++) {
      const r = await this.scan();
      scans.push(r.placement);
      if (scans.length >= min && scans[scans.length - 1] === scans[scans.length - 2]) break;
    }
    return { ...consensus(scans), scans };
  }

  display(text) {
    const t = String(text).replace(/[^\x20-\x7E]/g, '').slice(0, 15);
    return this.send(`display txt ${t}`);
  }
  audio(kind) { return this.send(`play audio ${kind}`); } // check | checkmate | error
  syncTime(blackMs, whiteMs) {
    const f = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    return this.send(`sync time ${f(blackMs)} ${f(whiteMs)}`);
  }
  scan() { return this.request('scan board', 'fen', 30000); }
  robotTurn() { return this.send('set robot turn'); }
  setVolume(v) { return this.send(`set volume ${Math.round(v)}`); }
  setWaitMinutes(m) { return this.send(`set wait minutes ${Math.round(m)}`); }
  forceReset() { return this.send('force reset'); }
  forceFold() { return this.send('force fold'); }
}
