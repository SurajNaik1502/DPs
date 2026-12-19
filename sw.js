const CACHE_NAME = 'annapurna-v3';
const ASSETS = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.svg', '/icon-512.svg'];

self.addEventListener('install', (event) => {
    event.waitUntil(
        Promise.all(ASSETS.map(async (asset) => {
            const cache = await caches.open(CACHE_NAME);
            try {
                const response = await fetch(asset, { cache: 'reload' });
                if (response.ok) await cache.put(asset, response.clone());
            } catch (error) {
                console.warn(`Could not cache ${asset}:`, error);
            }
        })).then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') return;

    const url = new URL(event.request.url);
    if (url.hostname === 'localhost' && url.port === '3001') return;

    event.respondWith(
        fetch(event.request)
            .then((response) => {
                if (response.ok) {
                    const clone = response.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
                }
                return response;
            })
            .catch(() => caches.match(event.request).then((cached) => cached || caches.match('/index.html')))
    );
});
