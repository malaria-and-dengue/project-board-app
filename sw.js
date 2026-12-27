/* Shows the notification. The push is empty: ask the board's script what happened */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("push", e => e.waitUntil((async () => {
  let m = {title:"Project Board", body:"Something changed on the board."};
  try{
    const saved = await (await caches.open("board")).match("link"), link = saved && await saved.text();
    if(link){ const got = await (await fetch(link+"&push=last", {cache:"no-store"})).json(); if(got && got.title) m = got; }
  }catch(x){}
  await self.registration.showNotification(m.title, {body:m.body, icon:"icon-192.png", badge:"badge.png", tag:"board-"+(m.at||0), data:"./"});
})()));
self.addEventListener("notificationclick", e => { e.notification.close(); e.waitUntil((async () => {
  const open = await self.clients.matchAll({type:"window"}); return open.length ? open[0].focus() : self.clients.openWindow("./");
})()); });
