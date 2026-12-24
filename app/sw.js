// Keeps the app working with no signal. Bump VERSION when any file changes.
// The prefix differs from version 1's (figo63-) so that neither clears the other's files.
const VERSION = 'f63v2-3';
const FILES = ['./', 'index.html', 'style.css', 'ui.js', 'dash.js', 'sensors.js', 'drivetrain.js', 'engine-audio.js',
  'pack-store.js', 'sim.js', 'cars.js', 'ignition.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png',
  'splash-1206x2622.png', 'splash-2622x1206.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('f63v2-') && k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
