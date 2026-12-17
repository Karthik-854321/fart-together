// Raft Together service worker: lets the game install as an app and keep working offline after the first visit.
const CACHE = 'raft-together-v8';
const CORE = ['./', './index.html', './net.js', './voice.js', './manifest.webmanifest', './icon.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('raft-together-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Never cache the room-code signaling traffic.
  if (url.protocol.startsWith('ws') || url.hostname.includes('peerjs.com')) return;

  const isDocument = request.mode === 'navigate' || url.pathname.endsWith('/index.html');
  if (isDocument) {
    // Network first so players always get the latest version, with an offline fallback.
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put('./index.html', copy));
          return response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Everything else (three.js, PeerJS, fonts, icons): cache first, then refresh in the background.
  event.respondWith(
    caches.match(request).then(hit => {
      const network = fetch(request)
        .then(response => {
          if (response.ok || response.type === 'opaque') {
            const copy = response.clone();
            caches.open(CACHE).then(cache => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => hit);
      return hit || network;
    })
  );
});
