const CACHE = 'munuki-pos-v7';
const CORE = ['/', '/pos', '/dashboard', '/inventory', '/sales', '/expenses', '/credit', '/daily-close', '/reports', '/settings', '/hr', '/audit-log', '/manifest.json'];

/** Reads the whole answer before storing it, with a limit, so one slow file cannot hold up the install. */
async function store(cache, url) {
  const res = await fetch(url, { credentials: 'same-origin', signal: AbortSignal.timeout(15000) });
  if (!res.ok) return null;
  const body = await res.arrayBuffer();
  await cache.put(url, new Response(body, { status: 200, headers: res.headers }));
  return body;
}

async function precache() {
  const cache = await caches.open(CACHE);
  const assets = new Set();
  for (const url of CORE) {
    try {
      const body = await store(cache, url);
      if (!body) continue;
      const text = new TextDecoder().decode(body);
      for (const m of text.matchAll(/(?:src|href)="([^"]+)"/g)) {
        if (m[1].startsWith('/_next/') || m[1].startsWith('/icons/')) assets.add(m[1]);
      }
    } catch { /* offline part-way: it is stored on the next visit instead */ }
  }
  for (const url of assets) {
    try { await store(cache, url); } catch { /* same */ }
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => { await precache(); await self.skipWaiting(); })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const old = keys.filter((k) => k !== CACHE);
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
    // A till left open would keep running the previous version, whose sales the
    // server no longer accepts. Reload it once onto this one.
    if (old.length) {
      const open = await self.clients.matchAll({ type: 'window' });
      await Promise.all(open.map((c) => c.navigate(c.url).catch(() => null)));
    }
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
