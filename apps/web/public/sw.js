// Alerts only. No fetch handler and no cache, so this worker can never serve a stale app.

const KINDS = ["approval", "input", "completed", "failed", "test"];

/** The payload when it has exactly the shape this worker knows, otherwise null. */
function readPayload(data) {
  try {
    const payload = data.json();
    const known =
      payload.v === 1 &&
      KINDS.includes(payload.kind) &&
      [payload.title, payload.body, payload.tag, payload.url].every(
        (value) => typeof value === "string",
      ) &&
      payload.title !== "" &&
      payload.tag !== "";
    return known ? payload : null;
  } catch {
    return null;
  }
}

/** The address of a page on this site that an app path names; anything else is the app's start. */
function appUrl(path) {
  const start = new URL("/", self.location.origin);
  try {
    if (!path.startsWith("/")) return start;
    const url = new URL(path, start);
    return url.origin === start.origin && !url.pathname.startsWith("//") ? url : start;
  } catch {
    return start;
  }
}

self.addEventListener("push", (event) => {
  // Every push has to show something, so an unknown payload shows the plain alert.
  const payload = readPayload(event.data);
  event.waitUntil(
    self.registration.showNotification(payload?.title ?? "codeQomposer needs you", {
      body: payload?.body,
      icon: "/icon-192x192.png",
      badge: "/badge-96x96.png",
      tag: payload?.tag,
      renotify: payload?.kind === "approval" || payload?.kind === "input",
      data: { url: payload?.url ?? "/" },
    }),
  );
});

async function openApp(url) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  // Frames, the other HTML pages and guest views cannot open a conversation.
  const apps = windows.filter(
    (client) =>
      client.frameType !== "nested" && !/\.html$|^\/guest/.test(new URL(client.url).pathname),
  );
  const app =
    apps.find((client) => client.focused) ??
    apps.find((client) => client.visibilityState === "visible") ??
    apps[0];
  if (!app) return self.clients.openWindow(url.href);
  // A message keeps the page and its drafts, which navigating the window would reload.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Client.postMessage takes no target origin.
  app.postMessage({ type: "t3code:open", url: url.pathname + url.search + url.hash });
  return app.focus();
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openApp(appUrl(event.notification.data?.url)));
});
