const CACHE_NAME = 'fund-research-static-v2';
const CACHE_PREFIX = 'fund-research-static-';
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/fund-research-192.png',
  '/icons/fund-research-512.png',
  '/icons/fund-research-192.svg',
  '/icons/fund-research-512.svg',
];

function isSameOrigin(request) {
  return new URL(request.url).origin === self.location.origin;
}

function isApiRequest(url) {
  return url.pathname === '/api' || url.pathname.startsWith('/api/');
}

function isAssetRequest(request, url) {
  return request.destination === 'script'
    || request.destination === 'style'
    || request.destination === 'font'
    || request.destination === 'image'
    || /\.(?:js|css|map|woff2?|ttf|otf|png|jpe?g|gif|svg|webp|ico)$/i.test(url.pathname);
}

async function putInCache(request, response) {
  if (!response || !response.ok || response.type === 'opaque') return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
  } catch {
    // A full/locked cache should not turn a successful network response into an error.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (!isSameOrigin(request) || isApiRequest(url)) return;

  const isNavigation = request.mode === 'navigate' || request.destination === 'document';
  if (isNavigation) {
    // Documents prefer fresh data, with an app-shell fallback only for navigation.
    event.respondWith(
      fetch(request)
        .then((response) => {
          void putInCache(request, response);
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          return cached || caches.match('/index.html');
        }),
    );
    return;
  }

  if (isAssetRequest(request, url)) {
    // Hashed JS/CSS and other static assets must never receive an HTML fallback.
    event.respondWith(
      caches.match(request).then((cached) => {
        const network = fetch(request).then((response) => {
          void putInCache(request, response);
          return response;
        });
        return cached || network;
      }),
    );
    return;
  }

  // Metadata/icons use network-first, then their exact cached response.
  event.respondWith(
    fetch(request)
      .then((response) => {
        void putInCache(request, response);
        return response;
      })
      .catch(() => caches.match(request)),
  );
});