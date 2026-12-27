// Fake lichess.org for browser tests (intercepts fetch). Not used in production.
(() => {
  const realFetch = window.fetch.bind(window);
  const enc = new TextEncoder();
  const L = { posted: [], moves: [], streams: {}, clock: { w: 900000, b: 900000 } };
  function ndjsonStream(key) {
    let ctrl;
    const rs = new ReadableStream({ start(c) { ctrl = c; } });
    L.streams[key] = { push: (o) => ctrl.enqueue(enc.encode(JSON.stringify(o) + '\n')), close: () => ctrl.close() };
    return new Response(rs, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
  }
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  const state = (extra = {}) => ({ type: 'gameState', moves: L.moves.join(' '), wtime: L.clock.w, btime: L.clock.b, winc: 10000, binc: 10000, status: 'started', ...extra });
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('https://lichess.org')) return realFetch(input, init);
    const u = new URL(url);
    const p = u.pathname;
    L.posted.push((init.method || 'GET') + ' ' + p);
    if (p === '/api/account') return json({ id: 'tester', username: 'Tester', perfs: { rapid: { rating: 1500, prov: true } } });
    if (p === '/api/account/playing') return json({ nowPlaying: [] });
    if (p === '/api/stream/event') return ndjsonStream('events');
    let m;
    if ((m = p.match(/^\/api\/board\/game\/stream\/(\w+)$/))) {
      const r = ndjsonStream('game');
      setTimeout(() => L.streams.game.push({ type: 'gameFull', id: m[1], speed: 'rapid', white: { id: 'tester', name: 'Tester', rating: 1500 }, black: { id: 'opp', name: 'Opponent', rating: 1620 }, clock: { initial: 900000, increment: 10000 }, initialFen: 'startpos', state: state() }), 50);
      return r;
    }
    if ((m = p.match(/^\/api\/board\/game\/(\w+)\/move\/(\w+)$/))) {
      L.moves.push(m[2]);
      setTimeout(() => L.streams.game.push(state()), 100);
      return json({ ok: true });
    }
    if ((m = p.match(/^\/api\/board\/game\/(\w+)\/resign$/))) { setTimeout(() => L.streams.game.push(state({ status: 'resign', winner: 'black' })), 100); return json({ ok: true }); }
    return json({ error: 'not mocked ' + p }, 404);
  };
  window.__li = {
    L,
    opponentMove: (uci) => { L.moves.push(uci); L.streams.game.push(state()); },
    end: (status, winner) => L.streams.game.push(state({ status, winner })),
  };
  localStorage.setItem(`lichess.token:${localStorage.getItem('activeProfile') || 'default'}`, 'lip_test');
})();
