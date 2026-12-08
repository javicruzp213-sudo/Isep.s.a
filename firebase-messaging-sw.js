// Service worker de notificaciones push del sitio del cliente (Firebase Cloud Messaging).
importScripts('https://www.gstatic.com/firebasejs/10.13.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.13.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyBQ3ojcGtxCkd8zWTFz3Z-bXZux4kU8VrU",
  authDomain: "isep-e7efe.firebaseapp.com",
  projectId: "isep-e7efe",
  storageBucket: "isep-e7efe.firebasestorage.app",
  messagingSenderId: "838801875419",
  appId: "1:838801875419:web:abef6e9fb2f0f7bcd907fe"
});

// Con mensajes tipo "notification" el navegador los muestra solo y abre el enlace al tocarlos.
const messaging = firebase.messaging();

// Mensajes que llegan SOLO con "data" (sin "notification"): los mostramos nosotros, con vibración.
// Los que traen "notification" ya los muestra el navegador, así no se duplican.
messaging.onBackgroundMessage(payload => {
  if (payload.notification) return;
  const d = payload.data || {};
  return self.registration.showNotification(d.title || 'ISEP', {
    body: d.body || '',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    vibrate: [200, 100, 200, 100, 200],
    tag: d.tag || d.folio || 'isep',
    renotify: true,
    data: { url: d.url || './', folio: d.folio || '' }
  });
});

// Al tocar un aviso propio (de chat o data-only) se abre o se enfoca la app.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const lista = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of lista) { if ('focus' in c) { await c.focus(); return; } }
    if (clients.openWindow) await clients.openWindow((event.notification.data && event.notification.data.url) || './');
  })());
});
