// The app itself is kept per version; recordings are kept by fingerprint. Only good, signed-in answers are stored.
const V = "road-shell-__VERSION__", SHELL = ["/", "/manifest.webmanifest", "/icon-192.png", "/apple-touch-icon.png"];
addEventListener("install", e => e.waitUntil((async () => {
  const c = await caches.open(V);
  await Promise.all(SHELL.map(async u => { const r = await fetch(u, {cache:"reload", credentials:"same-origin"}); if (!r.ok || r.redirected || (u === "/" && r.headers.get("x-road") !== "course")) throw new Error("not signed in"); await c.put(u, r); }));
  await skipWaiting();
})()));
addEventListener("activate", e => e.waitUntil((async () => { for (const k of await caches.keys()) if (k.startsWith("road-shell-") && k !== V) await caches.delete(k); await clients.claim(); })()));
addEventListener("fetch", e => {
  const u = new URL(e.request.url); if (e.request.method !== "GET" || u.origin !== location.origin) return;
  if (u.pathname === "/" || SHELL.includes(u.pathname)) e.respondWith(caches.open(V).then(c => c.match(u.pathname)).then(r => r || fetch(e.request)));
  else if (u.pathname.startsWith("/audio/")) e.respondWith(caches.open("road-audio").then(c => c.match(u.pathname+u.search)).then(r => r || fetch(e.request)));
});
