// Offline cache. Bump VERSION on every deploy.
const VERSION = 'cynus-v1.2.0';
const ASSETS = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/arrange.js', 'js/ble.js', 'js/board.js', 'js/book.js', 'js/chessutil.js', 'js/cynus.js', 'js/engine.js',
  'js/game.js', 'js/human.js', 'js/icons.js', 'js/lichess.js', 'js/personas.js', 'js/pupil.js', 'js/store.js', 'js/util.js', 'js/vision.js', 'js/analysis.js',
  'js/vendor/chess.js', 'js/vendor/stockfish/sf.js', 'js/vendor/stockfish/sf.wasm',
  'assets/icon.svg', 'assets/icon-180.png', 'assets/icon-192.png', 'assets/icon-512.png',
  ...['wK','wQ','wR','wB','wN','wP','bK','bQ','bR','bB','bN','bP'].map((p) => `assets/pieces/${p}.svg`),
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // never touch Lichess API calls
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return res;
    }))
  );
});
