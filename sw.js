/* Wegweiser – Service Worker (WebApp / Offline)
 * Bei jeder Änderung an App-Dateien VERSION erhöhen, damit installierte Apps aktualisiert werden.
 */
const VERSION = 'kw-2026-12-04-40';
const SHELL = `shell-${VERSION}`;
const DATA = 'data-v1';     // Standortdaten (network-first, offline aus Cache)
const MAP = 'map-v1';       // Hintergrundkarte (Kacheln, Schriften) – stale-while-revalidate
const MAP_MAX = 3000;

const SHELL_FILES = [
  './', './index.html', './manifest.webmanifest',
  './css/app.css', './js/app.js', './js/router.js', './js/pdr.js', './js/i18n.js', './js/pwa.js', './js/basemap.js',
  './vendor/maplibre-gl.js', './vendor/maplibre-gl.css', './vendor/qrcode.js', './vendor/glyphs.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png', './icons/favicon-32.png',
];
const DATA_FILES = ['./sites/index.json'];
const SITE_FILES = ['site.json', 'pois.json', 'graph.json', 'buildings.geojson', 'indoor.geojson', 'outdoor.geojson', 'surroundings.geojson', 'arrival.json'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL);
    await shell.addAll(SHELL_FILES);
    // alle Standorte vorab laden, damit die App auch offline vollständig ist
    const data = await caches.open(DATA);
    try {
      const res = await fetch('./sites/index.json', { cache: 'no-store' });
      const sites = await res.clone().json();
      await data.put('./sites/index.json', res);
      await Promise.all(sites.flatMap((s) => SITE_FILES.map((f) => data.add(`./sites/${s.id}/${f}`).catch(() => {}))));
    } catch (e) { /* offline beim Installieren – wird später nachgeladen */ }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = [SHELL, DATA, MAP];
    for (const k of await caches.keys()) if (!keep.includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

async function trim(cacheName, max) {
  const c = await caches.open(cacheName);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Hintergrundkarte (OpenFreeMap): schnell aus Cache, im Hintergrund aktualisieren
  if (url.hostname.endsWith('openfreemap.org')) {
    event.respondWith((async () => {
      const c = await caches.open(MAP);
      const hit = await c.match(req);
      const net = fetch(req).then((res) => {
        if (res.ok) { c.put(req, res.clone()); trim(MAP, MAP_MAX); }
        return res;
      }).catch(() => hit || Response.error());
      return hit || net;
    })());
    return;
  }
  if (url.origin !== location.origin) return;

  // Seitenaufrufe (auch mit ?from=…&to=…): Netz zuerst, offline die gespeicherte App
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        return res;
      } catch (e) {
        const c = await caches.open(SHELL);
        const page = url.pathname.endsWith('editor.html') ? null : await c.match('./index.html');
        return page || Response.error();
      }
    })());
    return;
  }

  // Standortdaten und Grundriss-Bilder: Netz zuerst (immer aktuell), offline aus Cache
  if (url.pathname.includes('/sites/')) {
    event.respondWith((async () => {
      const c = await caches.open(DATA);
      try {
        const res = await fetch(req, { cache: 'no-cache' });
        if (res.ok) c.put(req, res.clone());
        return res;
      } catch (e) {
        return (await c.match(req, { ignoreSearch: true })) || Response.error();
      }
    })());
    return;
  }

  // App-Dateien: aus Cache (Version im Cache-Namen), sonst Netz
  event.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: true });
    return hit || fetch(req);
  })());
});
