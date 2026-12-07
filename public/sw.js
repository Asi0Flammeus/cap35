/* Cap 35 : service worker. La coque est mise en cache à l'installation ;
   les 160 images sont rangées dans IMG par la page (app.js) avec une barre de progression.
   Le compte, l'envoi des résultats et l'administration passent toujours par le réseau. */
const SHELL = 'cap35-shell-v2';
const IMG = 'cap35-img-v1';
const FILES = [
  './', 'index.html', 'app.css', 'core.js', 'app.js', 'bank.json', 'manifest.webmanifest',
  'fonts/bric.woff2', 'fonts/fig.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png'
];
const NETWORK_ONLY = /^\/(api|admin|connexion|inscription|deconnexion|healthz)(\/|$)/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith('cap35-') && k !== SHELL && k !== IMG).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const good = (r) => r && r.ok && !r.redirected && r.type === 'basic';

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || NETWORK_ONLY.test(url.pathname)) return;

  if (url.pathname.indexOf('/img/') >= 0) {
    e.respondWith(caches.open(IMG).then((c) => c.match(req).then((hit) => hit || fetch(req).then((r) => {
      if (good(r)) c.put(req, r.clone());
      return r;
    }))));
    return;
  }

  /* Coque : réponse du cache tout de suite, mise à jour en fond pour la prochaine ouverture. */
  e.respondWith(caches.open(SHELL).then((c) => c.match(req, { ignoreSearch: true }).then((hit) => {
    const net = fetch(req).then((r) => { if (good(r)) c.put(req, r.clone()); return r; });
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    return net.catch(() => (req.mode === 'navigate' ? c.match('index.html') : Response.error()));
  })));
});
