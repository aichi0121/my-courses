self.addEventListener('push', event => {
  let message;
  try {
    message = event.data?.json();
  } catch {
    message = null;
  }
  event.waitUntil(self.registration.showNotification(message?.title || '課程提醒', {
    body: message?.body || '打開網站查看課程安排。'
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL('./#calendar', self.registration.scope);
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => client.url.startsWith(self.registration.scope));
    if (!existing) return self.clients.openWindow(url.href);
    const focused = await existing.navigate(url.href);
    return (focused || existing).focus();
  })());
});
