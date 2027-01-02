// Alerts, and a page that waits for the host while it is away. Nothing is ever cached, so this
// worker can never serve a stale app.

// No page depends on a version of this worker, so a new one need not wait for every window to close.
self.addEventListener("install", () => self.skipWaiting());

const KINDS = ["approval", "input", "completed", "failed", "test"];

/** The other HTML pages and guest views. */
const NOT_THE_APP = /\.html$|^\/guest/;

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
    (client) => client.frameType !== "nested" && !NOT_THE_APP.test(new URL(client.url).pathname),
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

/** Paths the host answers itself. Kept in line with DEV_PROXIED_PATH_PREFIXES by the worker's test. */
const HOST_PATHS = /^\/(?:api|oauth|\.well-known|ws|mcp)(?:\/|$)/;

/** What a proxy or tunnel answers for a host it cannot reach, or a host that is still starting. */
const HOST_AWAY = [502, 503, 504, 530];

// A sleeping computer often drops packets instead of refusing them, which a browser waits minutes on.
const PAGE_TIMEOUT_MS = 8_000;
// Shorter than a page gets, so a host that passes the check also has time to answer the reload.
const CHECK_TIMEOUT_MS = 5_000;
const CHECK_EVERY_MS = 5_000;

self.addEventListener("fetch", (event) => {
  const { request } = event;
  // Only opening a page of the app. Everything else reaches the host as if there were no worker.
  if (request.mode !== "navigate" || request.destination !== "document") return;
  if (request.method !== "GET") return;
  const { origin, pathname } = new URL(request.url);
  if (origin !== self.location.origin) return;
  if (HOST_PATHS.test(pathname) || NOT_THE_APP.test(pathname)) return;
  event.respondWith(openPage(request));
});

async function openPage(request) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, PAGE_TIMEOUT_MS, null);
  });
  // Giving fetch an abort signal would turn the navigation into an ordinary same-origin request.
  const response = await Promise.race([fetch(request).catch(() => null), timeout]);
  clearTimeout(timer);
  return response && !HOST_AWAY.includes(response.status) ? response : reconnectingPage();
}

/**
 * Stands in for the page that was asked for, at its own address, and reloads it once the host answers.
 * That address can hold a pairing token or sign-in code, so it is never read, shown or sent here.
 */
function reconnectingPage() {
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" content="#FCFBF7" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#132C28" media="(prefers-color-scheme: dark)" />
    <title>Reconnecting to your host… · codeQomposer</title>
    <style nonce="${nonce}">
      :root {
        --page: #fcfbf7;
        --ink: #132c28;
        --quiet: #47605a;
        --action: #1d4a41;
        --action-ink: #fcfbf7;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --page: #132c28;
          --ink: #fcfbf7;
          --quiet: #b4cdc0;
          --action: #fcfbf7;
          --action-ink: #132c28;
        }
      }
      body {
        box-sizing: border-box;
        display: grid;
        place-items: center;
        min-height: 100vh;
        min-height: 100dvh;
        margin: 0;
        padding: max(24px, env(safe-area-inset-top)) max(24px, env(safe-area-inset-right))
          max(24px, env(safe-area-inset-bottom)) max(24px, env(safe-area-inset-left));
        background: var(--page);
        color: var(--ink);
        font: 1rem/1.5 system-ui, sans-serif;
      }
      main {
        max-width: 26rem;
        text-align: center;
      }
      svg {
        width: 72px;
        height: 72px;
        border-radius: 18px;
      }
      h1 {
        margin: 24px 0 8px;
        font-size: 1.375rem;
        line-height: 1.3;
        text-wrap: balance;
      }
      p {
        margin: 0;
        color: var(--quiet);
        text-wrap: pretty;
      }
      button {
        display: block;
        min-width: 160px;
        min-height: 44px;
        margin: 24px auto 16px;
        padding: 8px 24px;
        border: 1px solid transparent;
        border-radius: 999px;
        background: var(--action);
        color: var(--action-ink);
        font: inherit;
        font-weight: 600;
        cursor: pointer;
      }
      button:focus-visible {
        outline: 3px solid var(--ink);
        outline-offset: 3px;
      }
      @media (max-height: 26rem) {
        svg {
          width: 44px;
          height: 44px;
          border-radius: 11px;
        }
        h1 {
          margin-top: 8px;
        }
        button {
          margin-block: 12px;
        }
      }
    </style>
  </head>
  <body>
    <main>
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <rect width="64" height="64" fill="#1D4A41" />
        <circle cx="29.4" cy="29.4" r="12.96" fill="none" stroke="#FCFBF7" stroke-width="5.22" />
        <circle cx="43.08" cy="43.08" r="6.12" fill="#FFCE68" stroke="#1D4A41" stroke-width="2.88" />
      </svg>
      <h1>Reconnecting to your host…</h1>
      <p>
        codeQomposer runs on your computer, and this device can't reach it right now. Check that the
        computer is awake and that both are online.
      </p>
      <button id="retry" type="button">Try again</button>
      <p id="status" role="status">codeQomposer opens by itself when your host is back.</p>
    </main>
    <script nonce="${nonce}">
      let timer;
      let checking = false;
      async function check() {
        if (checking) return;
        checking = true;
        clearTimeout(timer);
        try {
          const answer = await fetch("/", {
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(${CHECK_TIMEOUT_MS}),
          });
          // The manifest can be live before the app itself. A gateway may also return a sign-in page.
          const page = answer.ok ? await answer.text() : "";
          if (page.includes('id="root"') && page.includes("/manifest.webmanifest") && page.includes("codeQomposer")) {
            reload("Your host is back. Opening codeQomposer…");
            return;
          }
        } catch {}
        checking = false;
        if (!document.hidden) timer = setTimeout(check, ${CHECK_EVERY_MS});
      }
      function reload(message) {
        document.getElementById("status").textContent = message;
        location.reload();
      }
      // A real reload, which also reaches a sign-in page the check refuses to follow.
      document.getElementById("retry").addEventListener("click", () => {
        reload("Trying your host again…");
      });
      addEventListener("online", check);
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) check();
      });
      timer = setTimeout(check, ${CHECK_EVERY_MS});
    </script>
  </body>
</html>
`;
  return new Response(html, {
    status: 503,
    headers: {
      "Cache-Control": "no-store",
      "Content-Security-Policy": [
        "default-src 'none'",
        `style-src 'nonce-${nonce}'`,
        `script-src 'nonce-${nonce}'`,
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
      "Content-Type": "text/html; charset=utf-8",
      "Referrer-Policy": "no-referrer",
    },
  });
}
