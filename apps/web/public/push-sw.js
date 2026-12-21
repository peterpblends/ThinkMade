/* ThinkMade: shows "your podcast is ready" notifications and opens the podcast when one is tapped.
   Loaded into the service worker (see vite.config.ts, workbox.importScripts). */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/library';
  event.waitUntil(
    self.registration.showNotification(data.title || 'ThinkMade', {
      body: data.body || 'Your podcast is ready to listen.',
      tag: data.tag || undefined,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-96.png',
      data: { url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/library', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        // The app moves to the podcast itself, so nothing playing is interrupted by a reload.
        open.postMessage({ type: 'thinkmade:open', url });
        // Focusing can be refused (it needs the tap itself); the app has already moved to the podcast.
        return open.focus().catch(() => undefined);
      }
      return self.clients.openWindow(url);
    }),
  );
});
