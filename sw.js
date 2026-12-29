// Offline cache so the van unit loads (and the leveller works) with no signal.
// Bump VERSION on every release so phones pick up the new files.
const VERSION = 'vb-2026-12-29-1';
const FILES = [
  './',
  'index.html',
  'camp.html',
  'manifest.webmanifest',
  'css/app.css',
  'css/camp.css',
  'js/app.js',
  'js/store.js',
  'js/ui.js',
  'js/van.js',
  'js/cab.js',
  'js/level-math.js',
  'js/sensors.js',
  'js/siren.js',
  'js/notify.js',
  'js/link.js',
  'js/camera.js',
  'js/alarm.js',
  'js/camp/camp.js',
  'js/camp/drivers.js',
  'js/camp/protocol.js',
  'vendor/peerjs.min.js',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-512-maskable.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return; // ntfy, PeerJS server: network only
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match('index.html'))),
  );
});
