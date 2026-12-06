// Vixi AI service worker: web push only ("Notifications on this device" in Settings; packages/ui/src/lib/device-notify.ts).
// Payloads (services/control/src/services/push.ts sendWebPush), docs/NOTIFICATIONS.md:
// - alert: { title, body, url, kind, tag?, badge?, silent?, data: { sessionId?, runId?, requestId?, askKind?, ... } };
// - clear: { type: "clear", kind: "clear", tag, badge? }: answered or seen on another device: close the notice with that tag.
// No fetch handler: nothing is cached or intercepted.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

/** Kinds whose notice may carry Approve / Deny buttons: a chat's own approval card and a helper's approval ask. Never
 *  money (payments are `approval` / `payment_*` and always need the person's device approval in the app), never a
 *  computer's approval nudge (`node_approval`: answered on its own page). The app re-checks every card before it answers
 *  (packages/ui/src/lib/notice-actions.ts): a payment, a merge, a deletion or any card that needs Face ID / Touch ID only
 *  opens. Chrome has no inline reply in web push, so a question only opens its chat. */
function approvalActions(kind, data) {
  if (kind === "session_input") return !!data.runId;
  if (kind === "helper_input") return data.askKind !== "question" && !!data.requestId;
  return false;
}

/** The app path a notice opens: the server's url, else one made from the kind (older payloads, new kinds). */
function noticeUrl(p, data) {
  if (typeof p.url === "string" && p.url) return p.url;
  const kind = p.kind || "";
  if (kind === "device_paired" || kind === "device_removed") return "/app/devices";
  if (kind === "computer_offline" || kind === "work_moved" || kind === "computer_attention") {
    return data.sessionId ? `/app?s=${encodeURIComponent(data.sessionId)}` : "/app/devices";
  }
  return data.sessionId ? `/app?s=${encodeURIComponent(data.sessionId)}` : "/app";
}

function setBadge(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return Promise.resolve();
  const nav = self.navigator;
  try {
    if (n > 0 && nav && typeof nav.setAppBadge === "function") return nav.setAppBadge(Math.floor(n)).catch(() => undefined);
    if (n <= 0 && nav && typeof nav.clearAppBadge === "function") return nav.clearAppBadge().catch(() => undefined);
  } catch { /* no badging API */ }
  return Promise.resolve();
}

// Every alert that arrives is shown. The server already knows which chat is on screen (the app reports it on its realtime
// socket) and does not send a push for that chat, so there is nothing left to hide here. Hiding one anyway would break
// the browser's rule that a push shows a notification (Chrome then shows its own "This site has been updated in the
// background", Safari revokes the subscription after a few silent pushes), and the user would miss a chat that finished
// in a tab they are not looking at. The one exception is the clear message: it shows nothing on purpose (it removes a
// notice). Chrome tolerates an occasional push without a notice; the server sends a clear only for a tag it notified.
self.addEventListener("push", (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { body: e.data ? e.data.text() : "" }; }
  if (!p || typeof p !== "object") p = {};
  const data = p.data && typeof p.data === "object" ? p.data : {};
  if (p.type === "clear" || p.kind === "clear") {
    const tag = typeof p.tag === "string" ? p.tag : "";
    e.waitUntil((async () => {
      if (tag) for (const n of await self.registration.getNotifications({ tag })) n.close();
      await setBadge(p.badge);
    })());
    return;
  }
  // One notification per chat (or per thing): a repeat replaces the earlier one instead of stacking.
  const tag = (typeof p.tag === "string" && p.tag) || (data.sessionId ? `session:${data.sessionId}` : p.kind || "vixi");
  const url = noticeUrl(p, data);
  const opts = {
    body: p.body || "",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag,
    renotify: p.silent !== true,
    // Quiet hours: no sound or vibration (the server marks the push `silent`).
    ...(p.silent === true ? { silent: true } : {}),
    data: { ...data, url, kind: p.kind || "" },
  };
  if (approvalActions(p.kind, data)) {
    opts.actions = [{ action: "approve", title: "Approve" }, { action: "deny", title: "Deny" }];
    opts.requireInteraction = true;
  }
  e.waitUntil(Promise.all([self.registration.showNotification(p.title || "Vixi AI", opts), setBadge(p.badge)]));
});

/** The page a click opens: the notice's own url, plus `approve=<id>&choice=once|deny` for an Approve / Deny button.
 *  The page answers through the normal edge route (the edge adds the approval proof; this worker has no token). */
function clickUrl(n, action) {
  const d = (n && n.data) || {};
  const url = new URL(d.url || "/app", self.location.origin);
  if ((action === "approve" || action === "deny") && approvalActions(d.kind, d)) {
    const id = d.kind === "helper_input" ? d.requestId : d.runId;
    if (id) {
      if (!url.searchParams.get("s") && d.sessionId) url.searchParams.set("s", d.sessionId);
      url.searchParams.set("approve", id);
      url.searchParams.set("choice", action === "approve" ? "once" : "deny");
    }
  }
  return url;
}

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = clickUrl(e.notification, e.action);
  if (url.origin !== self.location.origin) return; // only our own pages
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const isApp = (c) => { try { return new URL(c.url).pathname.startsWith("/app"); } catch { return false; } };
    // The tab already on that chat, else any app tab (it routes in place), else a new window.
    const app = list.find((c) => c.url === url.href) || list.find(isApp) || list[0];
    if (app) {
      await app.focus();
      if (app.url === url.href) return;
      if (isApp(app)) {
        // The app routes itself without a reload (app-root listens for "vixi:open"); works for uncontrolled tabs too.
        app.postMessage({ type: "vixi:open", url: url.pathname + url.search + url.hash });
        return;
      }
      if ("navigate" in app) { try { await app.navigate(url.href); return; } catch { /* uncontrolled client */ } }
    }
    await self.clients.openWindow(url.href);
  })());
});
