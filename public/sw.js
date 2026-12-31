const CACHE = 'munuki-pos-v3';
const CORE = ['/', '/pos', '/dashboard', '/inventory', '/sales', '/expenses', '/daily-close', '/reports', '/settings', '/manifest.json'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(CORE.map((url) => cache.add(url).catch(() => null)));
    await self.skipWaiting();
  })());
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

  // Next static assets: cache first
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith((async () => {
      const cached = await caches.match(req);
      if (cached) return cached;
      try {
        const res = await fetch(req);
        if (res.ok) { const c = await caches.open(CACHE); c.put(req, res.clone()); }
        return res;
      } catch { return cached || Response.error(); }
    })());
    return;
  }

  // Navigation / pages: network first, fallback to cache (and fallback to /pos)
  if (req.mode === 'navigate' || req.headers.get('accept')?.includes('text/html') || req.headers.get('rsc') === '1') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res && res.ok) { const c = await caches.open(CACHE); c.put(req, res.clone()); }
        return res;
      } catch {
        const cached = await caches.match(req);
        if (cached) return cached;
        // fallback for app routes
        const path = url.pathname;
        const fallback = await caches.match(path) || await caches.match('/pos') || await caches.match('/');
        return fallback || new Response('<!doctype html><html><body><h3>Offline</h3><p>Reconnect and reload once.</p></body></html>', { headers: { 'content-type': 'text/html' } });
      }
    })());
    return;
  }

  // Other assets: stale-while-revalidate
  event.respondWith((async () => {
    const cached = await caches.match(req);
    const fetchPromise = fetch(req).then(async (res) => {
      if (res && res.ok) { const c = await caches.open(CACHE); c.put(req, res.clone()); }
      return res;
    }).catch(() => null);
    return cached || (await fetchPromise) || Response.error();
  })());
});
