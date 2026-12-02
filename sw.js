// 3BodyFlix app shell: pages always come from the network (so updates show at once);
// the saved copy is used only when there is no connection.
const CACHE = '3bf-shell-1';
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', 'logo.svg', 'icon-192.png'])).catch(() => {}));
});
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return; // everything else goes to the network untouched
  e.respondWith(fetch(e.request).catch(() => caches.match('./')));
});
