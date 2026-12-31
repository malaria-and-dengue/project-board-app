/* Keeps the app and the board page on the phone, so both open with no connection. And shows the notification: the push is empty, so ask the board's script what happened */
const SHELL = ["./", "index.html", "offline.js", "shim.js", "manifest.json", "home-192.png", "home-512.png", "badge.png"];
self.addEventListener("install", e => e.waitUntil(caches.open("shell").then(c => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting())));
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url); if(r.method!=="GET") return;
  if(u.origin===location.origin && u.pathname.endsWith("/board.html")) return e.respondWith(caches.open("board").then(c => c.match("page")).then(p => p || new Response("", {status:404})));
  const font = /^fonts\.(googleapis|gstatic)\.com$/.test(u.host);
  if(u.origin!==location.origin && !font) return;
  /* the app's own files: the newest when there is a connection, the kept copy when there isn't. Fonts never change */
  e.respondWith((async () => { const c = await caches.open("shell"), at = font ? r : u.origin+u.pathname, had = await c.match(at);   /* one copy, whatever follows the ? */
    if(font && had) return had;
    try{ const got = await fetch(r); if(got.ok || got.type==="opaque") await c.put(at, got.clone()); return got; }catch(x){ if(had) return had; throw x; } })());
});
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("push", e => e.waitUntil((async () => {
  let m = {title:"Majenda", body:"Something changed on the board."};
  try{
    const saved = await (await caches.open("board")).match("link"), link = saved && await saved.text();
    if(link){ const got = await (await fetch(link+"&push=last", {cache:"no-store"})).json(); if(got && got.title) m = got; }
  }catch(x){}
  await self.registration.showNotification(m.title, {body:m.body, icon:"home-192.png", badge:"badge.png", tag:"board-"+(m.at||0), data:/^l-[\w-]+$/.test(m.go) ? m.go : ""});
})()));
self.addEventListener("notificationclick", e => { e.notification.close(); e.waitUntil((async () => {
  /* The board is a frame inside the app, and counts as a window too. Only the app itself listens */
  const go = e.notification.data, app = (await self.clients.matchAll({type:"window"})).find(c => c.frameType!=="nested");
  if(!app) return self.clients.openWindow(go ? "./#go="+go : "./");
  if(go) app.postMessage({go}); return app.focus();
})()); });
