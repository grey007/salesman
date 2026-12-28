/* MS Goods — Salesman PWA service worker (v9 hardened) — pairs with app.js v9
   Scope-safe on shared github.io origin, ok-only caching, resilient install,
   network-first navigation with timed offline fallback. */
const VERSION = 'v9';
const CACHE_NAME = `ms-salesman-${VERSION}`;
const CACHE_PREFIX = 'ms-salesman-';
const ASSETS = ['./', './index.html', './style.css', './app.js', './manifest.webmanifest', './icon.svg'];
const CORE = new Set(['./', './index.html', './style.css', './app.js']);
const NAV_TIMEOUT_MS = 3500;
const SCOPE_PATH = new URL(self.registration.scope).pathname;
const OFFLINE_HTML = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MS Goods — Offline</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f1f5f6;font-family:system-ui,sans-serif;color:#172c38}.card{max-width:320px;margin:16px;background:#fff;border:1px solid #e2e9ec;border-radius:14px;padding:26px;text-align:center;box-shadow:0 6px 20px rgba(20,43,59,.08)}.mark{width:46px;height:46px;margin:0 auto 12px;border-radius:12px;background:#142b3b;color:#e5f2ef;display:grid;place-items:center;font-weight:900;font-size:20px}h1{font-size:16px;margin:0 0 6px;color:#142b3b}p{font-size:12px;color:#6c7d87;line-height:1.5;margin:0 0 16px}button{border:0;border-radius:10px;background:#147d78;color:#fff;font-weight:800;font-size:13px;padding:12px 18px;cursor:pointer;width:100%}</style></head><body><div class="card"><div class="mark">M</div><h1>You are offline</h1><p>App files are not cached on this device yet. Connect to the internet once, open the app, then it will work offline.</p><button onclick="location.reload()">Retry</button></div></body></html>';

function withTimeout(promise, ms) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('Navigation timeout')), ms);
    promise.then(v => { clearTimeout(t); res(v); }, err => { clearTimeout(t); rej(err); });
  });
}
function inScope(url) {
  if (url.pathname.indexOf(SCOPE_PATH) === 0) return true;
  return SCOPE_PATH.endsWith('/') && url.pathname === SCOPE_PATH.slice(0, -1);
}
self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    let coreOk = true;
    for (const asset of ASSETS) {
      try {
        const res = await fetch(asset, { cache: 'reload' });
        if (!res || !res.ok) throw new Error('Bad status for ' + asset);
        await cache.put(asset, res.clone());
      } catch (err) {
        if (CORE.has(asset)) coreOk = false;
      }
    }
    if (coreOk) await self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter(k => k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE_NAME).map(k => caches.delete(k).catch(() => {})));
    } catch (err) {}
    await self.clients.claim();
  })());
});
async function handleNavigate(req) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const res = await withTimeout(fetch(req), NAV_TIMEOUT_MS);
    if (res && res.ok) {
      cache.put('./index.html', res.clone()).catch(() => {});
      return res;
    }
  } catch (err) {}
  const cached = (await cache.match(req, { ignoreSearch: true }).catch(() => null)) ||
    (await cache.match('./index.html').catch(() => null)) ||
    (await cache.match('./').catch(() => null));
  return cached || new Response(OFFLINE_HTML, { status: 200, headers: { 'Content-Type': 'text/html;charset=utf-8' } });
}
async function handleAsset(req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req).catch(() => null);
  if (cached) return cached;
  try {
    const res = await fetch(req);
    if (res && res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin || !inScope(url)) return;
  if (req.mode === 'navigate') { e.respondWith(handleNavigate(req)); return; }
  e.respondWith(handleAsset(req));
});
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
