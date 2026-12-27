// Simulated Manya Cynus for browser tests: fake navigator.bluetooth speaking BLE protocol v3.9.
// Injected by tests/e2e.mjs before the app loads. Not used in production.
(() => {
  const enc = new TextEncoder(), dec = new TextDecoder();
  let ChessCls = null;
  const ready = import('/js/vendor/chess.js').then((m) => (ChessCls = m.Chess));
  const R = {
    game: null, flipped: false, engineOff: false, status: 'idling', log: [], connected: false,
    rotateWhenFlipped: true, failNextMove: false,
    // sensor faults: { b8: '' } = square never seen, { b8: 'p' } = piece always read as a black pawn
    misread: {}, misreadProb: 1,
  };
  let notifyCb = null;
  // fragment into 20-byte notifications like a small-MTU link, strictly in order
  let outQ = Promise.resolve();
  const send = (line) => {
    const bytes = enc.encode(line + '\r\n');
    outQ = outQ.then(async () => {
      for (let i = 0; i < bytes.length; i += 20) {
        const chunk = bytes.slice(i, i + 20);
        await new Promise((r) => setTimeout(r, 5));
        notifyCb?.({ target: { value: new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength) } });
      }
    });
  };
  const applyMisread = (p) => {
    const keys = Object.keys(R.misread);
    if (!keys.length) return p;
    const a = [];
    for (const ch of p.replace(/\//g, '')) { if (/\d/.test(ch)) for (let i = 0; i < +ch; i++) a.push(null); else a.push(ch); }
    for (const sq of keys) {
      const i = (8 - +sq[1]) * 8 + (sq.charCodeAt(0) - 97);
      if (a[i] && Math.random() < R.misreadProb) a[i] = R.misread[sq] || null;
    }
    let out = '';
    for (let r = 0; r < 8; r++) {
      let e = 0;
      for (let f = 0; f < 8; f++) { const x = a[r * 8 + f]; if (!x) e++; else { if (e) out += e; e = 0; out += x; } }
      if (e) out += e;
      if (r < 7) out += '/';
    }
    return out;
  };
  const placement = () => {
    const p = applyMisread(R.game.fen().split(' ')[0]);
    if (R.flipped && R.rotateWhenFlipped) {
      const rows = p.split('/').reverse().map((r) => r.split('').reverse().join(''));
      return rows.join('/');
    }
    return p;
  };
  let rx = '';
  function onCommand(cmd) {
    R.log.push(cmd);
    let m;
    if (cmd === 'set internal engine off') R.engineOff = true;
    else if ((m = cmd.match(/^set flip board (on|off)$/))) R.flipped = m[1] === 'on';
    else if (cmd === 'scan board' || cmd === 'get fen') setTimeout(() => send('fen: ' + placement()), 300);
    else if (cmd === 'set robot turn') pressClock();
    else if (cmd === 'get robot status') send(`robot is ${R.status}`);
    else if (cmd === 'get battery') send('battery: 8.1V-');
    else if (cmd === 'get software version') send('App version: V1.4.3');
    else if (cmd === 'get hardware version') send('hardware version: V1');
    else if (cmd === 'get serial number') send('serial 14d099f4901abd2d');
    else if ((m = cmd.match(/^move ([a-h][1-8])([a-h][1-8]) ([pnbrqkPNBRQK])$/))) {
      // forced move: physical coordinates (flip must be off), no checks
      R.status = 'moving';
      R.forced = (R.forced || 0) + 1;
      setTimeout(() => {
        const g = R.game;
        const pc = g.get(m[1]);
        if (pc) { g.remove(m[1]); g.put(pc, m[2]); }
        R.status = 'waiting';
      }, 600);
    }
    else if ((m = cmd.match(/^move ([a-h][1-8])([a-h][1-8])([qrbn])?$/))) {
      R.status = 'moving';
      setTimeout(() => {
        if (R.failNextMove) { R.failNextMove = false; }
        else R.game.move({ from: m[1], to: m[2], promotion: m[3] });
        R.status = 'waiting';
      }, 1500);
    }
  }
  function pressClock() {
    R.status = 'scanning';
    setTimeout(() => { R.status = 'waiting'; send('fen: ' + placement()); if (R.engineOff) send('get move'); }, 400);
  }
  const ch = {
    addEventListener: (ev, fn) => { if (ev === 'characteristicvaluechanged') notifyCb = fn; },
    removeEventListener: () => {},
    startNotifications: async () => {},
    writeValueWithoutResponse: async (buf) => {
      rx += dec.decode(buf);
      let i;
      while ((i = rx.indexOf('\n')) >= 0) { const c = rx.slice(0, i).replace(/\r/g, '').trim(); rx = rx.slice(i + 1); if (c) onCommand(c); }
    },
  };
  const device = {
    name: 'CYNUS-TEST01',
    addEventListener: () => {}, removeEventListener: () => {},
    gatt: {
      connected: false,
      connect: async () => { await ready; R.game ||= new ChessCls(); device.gatt.connected = true; R.connected = true; setTimeout(() => { send('promotions: ----'); send('fen: ' + placement()); }, 50); return { getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }; },
      disconnect: () => { device.gatt.connected = false; },
    },
  };
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => device }, configurable: true });
  window.__mock = {
    R,
    // the human physically moves a piece (SAN or {from,to})
    human: (mv) => R.game.move(mv),
    pressClock,
    tamper: (sq) => R.game.remove(sq),
    reset: () => { R.game = new ChessCls(); },
    // put all 32 pieces on random squares (like after a game when you sweep them around)
    scramble: (seed = 7) => {
      let a = seed; const rnd = () => ((a = (a * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      const g = R.game; const pieces = [];
      for (const row of new ChessCls().board()) for (const s of row) if (s) pieces.push({ type: s.type, color: s.color });
      g.clear();
      const sqs = []; for (const f of 'abcdefgh') for (let r = 1; r <= 8; r++) sqs.push(f + r);
      sqs.sort(() => rnd() - 0.5);
      pieces.forEach((p, i) => g.put(p, sqs[i]));
    },
  };
})();
