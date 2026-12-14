// Arquivo Noir (web): receives notifications (Duo invites, daily case reminder) and opens the game on tap.
const APP = '/arquivo-noir/jogar';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch (_) {}
  const data = d.data || {};
  e.waitUntil(
    self.registration.showNotification(d.title || 'Arquivo Noir', {
      body: d.body || '',
      icon: APP + '/icon-192.png',
      badge: APP + '/icon-192.png',
      tag: data.kind === 'pair' && data.id ? 'pair-' + data.id : data.kind || 'noir',
      data,
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  const url = data.kind === 'pair' && data.id ? APP + '?pair=' + encodeURIComponent(data.id) : APP;
  e.waitUntil(
    (async () => {
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of list) {
        if (new URL(c.url).pathname.startsWith(APP)) {
          await c.focus();
          if (data.kind === 'pair') c.postMessage({ kind: 'pair', id: data.id });
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
