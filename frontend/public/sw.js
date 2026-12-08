const CACHE_NAME = 'manasvi-foods-v4';
const MENU_CACHE = 'manasvi-foods-menu-v4';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll([
        '/',
        '/index.html',
        '/manifest.webmanifest',
        '/favicon.svg',
        '/icon-192.png',
        '/icon-512.png',
        '/apple-touch-icon-180.png',
      ])
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== MENU_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;

  const url = new URL(request.url);
  if (url.pathname.startsWith('/videos/')) return;
  if (url.pathname === '/api/menu' || url.pathname === '/api/slots' || url.pathname === '/api/health') {
    // Stale-while-revalidate for menu & slots so offline shell still renders cached menu
    event.respondWith(
      caches.open(MENU_CACHE).then(async (cache) => {
        try {
          const networkRes = await fetch(request);
          if (networkRes.ok) {
            cache.put(request, networkRes.clone());
          }
          return networkRes;
        } catch {
          const cached = await cache.match(request);
          if (cached) {
            return new Response(cached.body, {
              status: cached.status,
              statusText: cached.statusText,
              headers: {
                'Content-Type': cached.headers.get('Content-Type') || 'application/json',
                'X-From-Cache': 'true',
              },
            });
          }
          return new Response(JSON.stringify({ error: 'OFFLINE', message: 'Offline and no cached menu' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      })
    );
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((res) => {
          if (res.status === 200 && url.origin === self.location.origin) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(() => cached || caches.match('/index.html'));
      return cached || fetchPromise;
    })
  );
});
