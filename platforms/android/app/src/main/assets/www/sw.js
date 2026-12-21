/* F/X PROTOCOL — offline service worker (cache-first, versioned) */
'use strict';
const CACHE = 'fx-protocol-v11'; // 2026-11-05 续4：修复「创建操盘房」按钮不可点(队长无房时也能建房) + 系统用户数据重置
const BASE = new URL(self.registration.scope).pathname;
const ASSETS = [
  './', './index.html', './style.css', './game.js',
  './cloud.js', './cloud.config.js',
  './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
  './audio/bgm-1.mp3', './audio/bgm-2.mp3'
].map(p => new URL(p, BASE).href);

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    // Audio is large: cache it but never fail the install if one file is missing.
    await Promise.all(ASSETS.map(async u => {
      try { await c.add(new Request(u, { cache: 'reload' })); } catch (err) { /* optional asset */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  // /api 请求（鉴权/数据同步）必须直连后端，绝不做任何缓存或离线兜底，否则会导致
  // 登录态失效、数据错乱。无论当前同源还是跨源部署，都直接网络透传。
  if (url.pathname.startsWith('/api')) {
    e.respondWith(fetch(req, { cache: 'no-store' }));
    return;
  }
  if (req.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;

  // Navigations: network-first so a deployed update is picked up, offline fallback to cache.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const c = await caches.open(CACHE);
        c.put(new URL('./index.html', BASE).href, fresh.clone());
        return fresh;
      } catch (err) {
        const c = await caches.open(CACHE);
        return (await c.match(new URL('./index.html', BASE).href)) || Response.error();
      }
    })());
    return;
  }

  // Static assets: cache-first, populate on miss.
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req);
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    } catch (err) {
      return (await c.match(req)) || Response.error();
    }
  })());
});
