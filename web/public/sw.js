// SPDX-License-Identifier: AGPL-3.0-only

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("push", (event) => {
  let data;
  try { data = event.data?.json(); } catch { return; }
  if (!data || typeof data.title !== "string") return;
  const actions = [];
  if (data.acknowledgeUrl) actions.push({ action: "acknowledge", title: "Acknowledge" });
  if (data.resolveUrl) actions.push({ action: "resolve", title: "Resolve" });
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body, tag: data.tag, icon: "/icon-192.png", actions,
    data: { acknowledge: data.acknowledgeUrl, resolve: data.resolveUrl },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const candidate = event.notification.data?.[event.action];
  let target = self.location.origin + "/";
  if (typeof candidate === "string") {
    try {
      const url = new URL(candidate);
      if (url.origin === self.location.origin && url.pathname === "/notification-action") target = url.href;
    } catch { /* Keep the fallback URL. */ }
  }
  event.waitUntil(self.clients.openWindow(target));
});
