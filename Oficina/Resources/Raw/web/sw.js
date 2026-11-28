'use strict';

/* ============================================================
 * Service worker: guarda o "casco" do app para abrir offline.
 *
 * No Android o app roda em file:///android_asset/, onde o service
 * worker nao se registra; o codigo em storage.js trata o erro.
 * Serve quando a mesma web e aberta por http(s) (celular ou desktop).
 * ============================================================ */

const CACHE = 'oficina-v1';
const CASCO = [
  './',
  './index.html',
  './css/styles.css',
  './js/storage.js',
  './js/imagens.js',
  './js/modelo.js',
  './js/app.js',
  './manifest.json',
  './icons/favicon.svg',
];

self.addEventListener('install', ev => {
  ev.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(CASCO))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', ev => {
  ev.waitUntil(
    caches.keys()
      .then(chaves => Promise.all(
        chaves.filter(k => k !== CACHE).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', ev => {
  const req = ev.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  ev.respondWith(
    caches.match(req).then(cacheado => {
      const rede = fetch(req).then(res => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copia = res.clone();
          caches.open(CACHE).then(c => c.put(req, copia)).catch(() => { });
        }
        return res;
      }).catch(() => cacheado);
      return cacheado || rede;
    })
  );
});