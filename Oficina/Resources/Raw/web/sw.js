'use strict';

/* ============================================================
 * Service worker: guarda o "casco" do app para abrir offline.
 *
 * No Android o app roda em file:///android_asset/, onde o service
 * worker nao se registra; o codigo em storage.js trata o erro.
 * Serve quando a mesma web e aberta por http(s) (celular ou desktop).
 * ============================================================ */

// Mude a versao a cada publicacao: e o que faz o navegador trocar o casco antigo.
const CACHE = 'oficina-v3';
const CASCO = [
  './',
  './index.html',
  './css/styles.css',
  './js/storage.js',
  './js/imagens.js',
  './js/modelo.js',
  './js/config-drive.js',
  './js/sync.js',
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

  // Rede primeiro, cache so sem internet. Servir do cache primeiro
  // misturava versoes depois de uma publicacao (index.html antigo com
  // app.js novo) e a tela quebrava.
  ev.respondWith(
    fetch(req).then(res => {
      if (res && res.status === 200 && res.type === 'basic') {
        const copia = res.clone();
        caches.open(CACHE).then(c => c.put(req, copia)).catch(() => { });
      }
      return res;
    // ignoreSearch: o index.html pede "app.js?v=3", o casco guarda "app.js".
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(cacheado => cacheado || Response.error()))
  );
});