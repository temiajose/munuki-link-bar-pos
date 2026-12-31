const CACHE = 'munuki-pos-v4';
const CORE = ['/', '/pos', '/dashboard', '/inventory', '/sales', '/expenses', '/daily-close', '/reports', '/settings', '/manifest.json'];

async function precache() {
  const cache = await caches.open(CACHE);
  await Promise.all(CORE.map(async (url) => {
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (res.ok) {
        await cache.put(url, res.clone());
        const text = await res.text();
        const urls = [...text.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]).filter(u => u.startsWith('/_next/') || u.startsWith('/icons/'));
        await Promise.all(urls.map(u => fetch(u).then(r => { if (r.ok) return cache.put(u, r); }).catch(() => null)));
      }
    } catch {}
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => { await precache(); await self.skipWaiting(); })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req);

    // For navigations/RSC, try network then cache
    if (req.mode === 'navigate' || req.headers.get('rsc') === '1' || req.headers.get('next-router-prefetch') === '1') {
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        if (cached) return cached;
        const fallback = await cache.match(url.pathname) || await cache.match('/pos') || await cache.match('/');
        return fallback || new Response('Offline - please reconnect and reload once.', { status: 503, headers: { 'content-type': 'text/plain' } });
      }
    }

    // For static assets, cache first
    if (cached) {
      fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); }).catch(() => {});
      return cached;
    }
    try {
      const res = await fetch(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      return new Response('', { status: 504 });
    }
  })());
});
