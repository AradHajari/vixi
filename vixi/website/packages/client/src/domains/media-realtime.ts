// Live browser, live screens, files, media finder, and realtime WebSocket client methods (BE-22).
import type {
  ApprovalState, AuthResult, ClientConfig, CodingEngine, ComputerNode, Connection, CredentialRequest, DataExport, Device, DeviceInfo, InstanceState,
  NodeApproval, NodeApprovalProof, PairInfo, ReviewMode, SessionApprovalMode, Settings, SsoDiscovery, StartersReply, User,
  ApprovePaymentBody, Billing, LimitRaise, BillingInterval, BillingInvoice, PaidPlanId, Payment, PaymentMethod, PlanId, PurchaseIntentResult, RouteKind,
  SubscribeBody, SubscribeResult, SubscriptionProvider, UsageReport,
  OrgUsageMember, OrgUsageSummary, PlanUsage, UsageItems, UsageQuery, UsageSummary,
  NotifyPrefPatch, NotifyPrefs, BrowserFrame, BrowserInput, BrowserView,
  FileInfo, FileLink, FileLinkExpiryDays, ListFilesOptions,
  ContextMeter, ModelChoiceState, SessionModelTier, SiteLoginRow, SocialProvider,
} from "@hermes/protocol";
import { FILES_EDGE_PATH, parseBrowserFrame, parseBrowserView, refreshSigningString, usageQueryString } from "@hermes/protocol";
import { readSse } from "../sse";
import { EventSeqTracker } from "../sync";
/** How long a reopened socket waits for the edge's `subscribed` frame before it resyncs anyway (older edges send none). */
const SUBSCRIBED_WAIT_MS = 1500;
import { resilientSse, type KickSource, type StreamConn } from "../resilient-stream";
import { WorkApi } from "../work";
import { FactoryApi } from "../factory";
import { TimeApi } from "../time";
import { ShopifyApi } from "../shopify";
import { uploadFile, type UploadOptions, type UploadSource } from "../files";
import { mediaJobPath, type MediaJob, type TitleCard } from "../media";
import { changeActionResult, cleanChanges, type ChangeActionResult, type ChangeDiff, type ChangeRecord } from "../changes";
import { mergePairedComputers } from "../computers";
import { SwarmLiveApi } from "../helper-live";
import { AccountEvents } from "../account-events";
import { ScreensApi, type StreamScreensOptions } from "../screens";
import {
  abortableSleep, approvalOf, BROWSER_PATH, CHAT_IDLE_MS, cleanSession, filePath, followCursor,
  HermesApiError, HISTORY_REDIRECTED, HOLD_DEFAULT_MS, HOLD_MAX_MS, INSTANCE_UNAVAILABLE, KNOW,
  qs, renewRetryMs, SOCKET_PING_MS, StreamStalledError, TELEGRAM_LINK_PATH, toChatEvent, toError,
  TOKEN_RENEW_AHEAD_MS, TOKEN_RENEW_MIN_MS, TOKENS_KEY, unwrapSession, VIEWING_REPEAT_MS, WHATSAPP_LINK_PATH, withRunActive,
  type ApprovalChoice, type ApprovalAnswerResult, type ApprovalRequest, type ArchivedFact,
  type BackgroundProcess, type BackgroundTurnStamp, type ChatEvent, type ClientOptions, type ConnectionStart,
  type ConnectorRequest, type CreateWorkspaceBody, type FactMetaPatch, type FinishedBackgroundProcess,
  type MemNode, type MemoryExport, type MemoryImportResult, type MemoryOverview, type MemoryReviewStatus,
  type MemorySearchResult, type Origin, type ResetScope, type RunnerPlacement, type SeqChatEvent,
  type Session, type SessionActivity, type SessionBranch, type SessionDevices, type SessionMessage,
  type SessionRewind, type SessionSearchHit, type SessionState, type SessionWorkspace, type SkillLeaf,
  type SkillNode, type StoredApproval, type TelegramLink, type Tokens, type Undo, type UnknownConnectionStart,
  type UpdateWorkspaceBody, type WhatsAppLink, type WorkspaceBrief, type WorkspaceBriefVersion,
  type WorkspaceDetail, type WorkspaceSuggestion, type WorkspaceSummary, type AttachOpts,
} from "../types";

import { SessionsDomain } from "./sessions";

export class HermesClient extends SessionsDomain {
  // ---------- live browser (docs/BROWSER-VIEW.md) ----------
  browserView() { return this.request<unknown>("edge", `${BROWSER_PATH}/view`).then(parseBrowserView); }
  /**
   * Watches the cloud browser: `view` on every change, `frame` for the `tabs` asked for (none = no frames).
   * Resolves when the stream ends; the caller reconnects (`runBrowserStream`). Malformed events are dropped, never half-applied.
   */
  async browserStream(opts: { tabs?: string[]; signal?: AbortSignal; onView?: (v: BrowserView) => void; onFrame?: (f: BrowserFrame) => void; onActivity?: () => void }): Promise<void> {
    const q = opts.tabs?.length ? `?tabs=${opts.tabs.map(encodeURIComponent).join(",")}` : "";
    const res = await this.raw("edge", `${BROWSER_PATH}/stream${q}`, { signal: opts.signal, headers: { accept: "text/event-stream" } }, false, this.opts.streamFetch ?? this.f);
    opts.onActivity?.();
    await readSse(res, (e) => {
      try {
        const data = JSON.parse(e.data);
        if (e.event === "view") opts.onView?.(parseBrowserView(data));
        else if (e.event === "frame") opts.onFrame?.(parseBrowserFrame(data));
      } catch { /* off-contract event */ }
    }, opts.signal, opts.onActivity);
  }
  /** Click/scroll/type into a tab the agent handed off. 409 `not_handed_off` otherwise. */
  browserInput(input: BrowserInput) { return this.request<{ ok: boolean }>("edge", `${BROWSER_PATH}/input`, { method: "POST", json: input }); }
  /** The user is done with a handed-off tab. */
  releaseBrowserTab(tab: string) { return this.request<{ ok: boolean }>("edge", `${BROWSER_PATH}/tabs/${encodeURIComponent(tab)}/release`, { method: "POST", json: {} }); }
  closeBrowserTab(tab: string) { return this.request<{ ok: boolean }>("edge", `${BROWSER_PATH}/tabs/${encodeURIComponent(tab)}`, { method: "DELETE" }); }
  activateBrowserTab(tab: string) { return this.request<{ ok: boolean }>("edge", `${BROWSER_PATH}/tabs/${encodeURIComponent(tab)}/activate`, { method: "POST", json: {} }); }

  // ---------- live screens (docs/SCREEN-VIEW.md) ----------
  /** Every paired computer with its newest activity; with `sessionId`, that chat's devices first. */
  screensView(sessionId?: string | null) { return this.screens.view(sessionId); }
  /** Watches screens until `signal` aborts (reconnects by itself): `onView` on change, `onFrame` for `devices`. */
  streamScreens(opts: StreamScreensOptions) { return this.screens.stream(opts); }

  // ---------- files (docs/FILES.md) ----------
  /** Uploads a file (single request ≤ 8 MiB, else chunked with resume + retries). Abort with `opts.signal`. */
  uploadFile(src: UploadSource, opts?: UploadOptions): Promise<FileInfo> { return uploadFile(this, src, opts); }
  fileMeta(id: string) { return this.request<FileInfo>("edge", `${FILES_EDGE_PATH}/${encodeURIComponent(id)}/meta`); }
  listFiles(opts: ListFilesOptions = {}): Promise<FileInfo[]> { return this.listFilesPage(opts).then((r) => r.files); }
  /** One page of files, newest first; `more` = older files exist (pass the last one as `before`/`beforeId`). */
  listFilesPage(opts: ListFilesOptions = {}): Promise<{ files: FileInfo[]; more: boolean }> {
    const q = new URLSearchParams();
    if (opts.sessionId) q.set("session", opts.sessionId);
    if (opts.direction) q.set("direction", opts.direction);
    const query = opts.q?.trim().slice(0, 200);
    if (query) q.set("q", query);
    if (opts.kinds?.length) q.set("kind", opts.kinds.join(","));
    if (opts.before) q.set("before", opts.before);
    if (opts.before && opts.beforeId) q.set("beforeId", opts.beforeId);
    if (opts.limit) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return this.request<{ files?: FileInfo[]; more?: boolean } | FileInfo[]>("edge", `${FILES_EDGE_PATH}${qs ? `?${qs}` : ""}`, { signal: opts.signal })
      .then((r) => (Array.isArray(r) ? { files: r, more: false } : { files: r.files ?? [], more: r.more === true }));
  }
  /** Moves a file to the instance's trash; `restoreFile` brings it back within `restorableUntil` (1 h). */
  deleteFile(id: string) { return this.request<{ ok: boolean; restorableUntil?: string }>("edge", `${FILES_EDGE_PATH}/${encodeURIComponent(id)}`, { method: "DELETE" }); }
  /** Undo for `deleteFile`. 404 once the trash was purged (or on an instance without restore). */
  restoreFile(id: string) { return this.request<FileInfo>("edge", `${FILES_EDGE_PATH}/${encodeURIComponent(id)}/restore`, { method: "POST", json: {} }); }
  /** Public link anyone can open without a Vixi account (docs/FILES.md §6). 409 `too_many_links` past 10 per file. */
  createFileLink(id: string, opts: { expiresInDays?: FileLinkExpiryDays } = {}) {
    return this.request<FileLink>("edge", `${FILES_EDGE_PATH}/${encodeURIComponent(id)}/links`, { method: "POST", json: opts.expiresInDays ? { expiresInDays: opts.expiresInDays } : {} });
  }
  /** Active public links: one file's, or all of them (Files panel "Public" pills). */
  listFileLinks(fileId?: string) {
    return this.request<{ links?: FileLink[] }>("edge", fileId ? `${FILES_EDGE_PATH}/${encodeURIComponent(fileId)}/links` : `${FILES_EDGE_PATH}/links`)
      .then((r) => r.links ?? []);
  }
  /** Stop sharing: the link stops working right away. */
  revokeFileLink(linkId: string) { return this.request<{ ok: boolean }>("edge", `${FILES_EDGE_PATH}/links/${encodeURIComponent(linkId)}`, { method: "DELETE" }); }
  /** Registers a workspace path (e.g. from an upstream `MEDIA:/path` line) as an output file. */
  resolveFile(path: string) { return this.request<FileInfo>("edge", `${FILES_EDGE_PATH}/resolve`, { method: "POST", json: { path } }); }
  /** A file's bytes (or its thumbnail) fetched with the bearer. Throws HermesApiError (e.g. 404 no_thumbnail). */
  fetchFile(id: string, opts: { thumb?: boolean; width?: number; preview?: boolean; download?: boolean; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<Response> {
    return this.raw("edge", filePath(id, opts), { signal: opts.signal, headers: opts.headers });
  }
  /** Edge URL of a file, for platforms that send the auth headers themselves (see authHeaders()). */
  fileUrl(id: string, opts: { thumb?: boolean; width?: number; preview?: boolean; download?: boolean } = {}): string { return this.opts.edgeUrl + filePath(id, opts); }
  // ---------- media finder (docs/MEDIA.md) ----------
  private mediaUrls = new Map<string, { url: string; until: number }>();
  /**
   * A signed edge URL (`/m/<token>`, 6 h) a <video>/<audio> element can stream with Range, for a stored file
   * (`fileMediaPath(id)`) or a running download (`jobStreamPath(job)`). Cached until 10 minutes before it expires.
   * Throws on an edge without signed URLs (404/405): callers fall back to fetching the bytes.
   */
  async mediaUrl(path: string): Promise<string> {
    const hit = this.mediaUrls.get(path);
    if (hit && hit.until > Date.now()) return hit.url;
    const r = await this.request<{ url: string; expiresAt: string }>("edge", "/u/edge/media-url", { method: "POST", json: { path } });
    const url = this.opts.edgeUrl + r.url;
    this.mediaUrls.set(path, { url, until: Date.parse(r.expiresAt) - 10 * 60_000 });
    return url;
  }
  /** A media_get download as the live card shows it; asking also lets the instance hand a finished one over. */
  mediaJob(id: string, signal?: AbortSignal) { return this.request<MediaJob>("edge", mediaJobPath(id), { signal }); }
  cancelMediaJob(id: string) { return this.request<{ ok: boolean; state: string }>("edge", mediaJobPath(id), { method: "DELETE" }); }
  titleCard(id: string, signal?: AbortSignal) { return this.request<TitleCard>("edge", mediaJobPath(id), { signal }); }
  /** The title card's cover / poster (fetched by the instance from the catalog once, served from there). */
  titleCardImage(id: string, signal?: AbortSignal) { return this.raw("edge", `${mediaJobPath(id)}/image`, { signal }); }

  /** `{authorization: "Bearer …"}` with a fresh access token (empty when signed out). */
  async authHeaders(): Promise<Record<string, string>> {
    const tok = await this.accessToken();
    return tok ? { authorization: `Bearer ${tok}` } : {};
  }

  // ---------- realtime ----------
  /**
   * Asks the API whether this session still exists. A dead one ends in `clear()` through the normal 401 → refresh → 401 chain
   * (`onAuthChange(false)`); a network error changes nothing, so a flaky connection never signs anyone out.
   */
  private async probeSession(): Promise<void> {
    if (!this.tokens) return;
    try { await this.raw("api", "/v1/me"); } catch { /* network or server trouble: keep the session, keep retrying */ }
  }

  /**
   * The realtime socket. Close codes from the edge: 4003 = this device was signed out (probe, which signs out locally once the
   * server confirms), 4004 = access token expired (refresh before reconnecting). A refused upgrade (HTTP 401) reaches a
   * browser only as an opaque 1006 before `open`, so two closes in a row without ever opening also probe the session
   * (at most every 30 s). With no tokens at all the loop stops instead of retrying forever.
   */
  connect(handlers: {
    onFrame?: (f: { ch: string; kind: string; body?: unknown; id?: string }) => void;
    onState?: (s: "connecting" | "open" | "closed") => void;
    /** Reported on every (re)connect so the cloud prewarms a sleeping Hermes; default: page/app visible. */
    isForeground?: () => boolean;
    /**
     * The chat on screen (contract D), read on every (re)connect and every repeat: the server sends no "done" / "needs
     * input" push for a chat someone is looking at. Leave it out and presence frames carry no `viewing` (as before).
     */
    viewing?: () => string | null;
    /**
     * Every `open` after the first: events pushed while the socket was down are lost, so reload what they would have
     * changed (the chat list, the open chat's run state, computers). `downMs` = how long the socket was away.
     */
    onReconnect?: (info: { downMs: number }) => void;
  }) {
    const WS = this.opts.WebSocketImpl ?? WebSocket;
    let ws: WebSocket | null = null;
    let closed = false;
    let attempt = 0;
    let unopened = 0;
    let lastProbe = 0;
    let forceRefresh = false;
    let opens = 0;
    let downSince = 0;
    let ping: ReturnType<typeof setInterval> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let renew: ReturnType<typeof setTimeout> | null = null;
    let repeat: ReturnType<typeof setInterval> | null = null;
    let foreground: boolean | null = null;
    let lastPresence = 0;
    // `client.events` socket signals: `live` = this connection reported an open socket that has not been reported down;
    // `dropped` = it reported a drop (`final: false`) and has not reopened since, so stopping for good owes a `final: true`.
    let live = false;
    let dropped = false;
    // Account events carry a per-user `seq` (control, Redis INCR): a jump that is not filled within 1.5 s means frames
    // were lost on this open socket, so everything a reconnect reloads is reloaded now (`onReconnect`, `open` listeners).
    const seqs = new EventSeqTracker(() => {
      try { handlers.onReconnect?.({ downMs: 0 }); } catch { /* a listener's bug must not break the socket */ }
      this.events.resync();
    });
    // A reopened socket resyncs once the edge has subscribed it to the account's events (its `subscribed` frame), so a
    // reload cannot race events that would still be missed; an older edge sends none: then 1.5 s after open.
    let pendingOpen: { reconnect: boolean; downMs: number; timer: ReturnType<typeof setTimeout> } | null = null;
    const cancelPendingOpen = () => { if (pendingOpen) { clearTimeout(pendingOpen.timer); pendingOpen = null; } };
    const reportDown = (final: boolean) => {
      if (live) { live = false; dropped = !final; this.events.socketClosed({ final }); }
      else if (final && dropped) { dropped = false; this.events.socketClosed({ final: true }, false); }
    };
    const isFg = () => foreground ?? (handlers.isForeground ? handlers.isForeground()
      : typeof document !== "undefined" ? document.visibilityState !== "hidden" : true);
    const sendPresence = () => {
      if (ws?.readyState !== 1) return false;
      const fg = isFg();
      // `viewing` only counts while the app is in front; null clears the claim at once.
      const body = handlers.viewing ? { foreground: fg, viewing: fg ? handlers.viewing() ?? null : null } : { foreground: fg };
      ws.send(JSON.stringify({ ch: "presence", kind: "foreground", body }));
      lastPresence = Date.now();
      return true;
    };
    // Contract A: a new access token goes to the open socket at once, so the edge moves its expiry instead of closing
    // with 4004. An older edge answers with an error frame, which is ignored: its 4004 close + reconnect still works.
    const onToken = (token: string) => { if (ws?.readyState === 1) ws.send(JSON.stringify({ ch: "auth", kind: "token", body: { token } })); };
    this.tokenListeners.add(onToken);
    /** While the socket is open nothing else may be making requests (an idle tab): refresh ahead of the expiry ourselves. */
    // `failures` = renewals that failed in a row: each retry waits twice as long (5 s, 10 s, 20 s ... 60 s, jittered), so a
    // control outage near every client's expiry is not hit by all of them every 5 s.
    const armRenew = (failures = 0) => {
      if (renew) clearTimeout(renew);
      renew = null;
      if (closed || !this.tokens) return;
      const wait = failures > 0 ? renewRetryMs(failures)
        : Math.max(TOKEN_RENEW_MIN_MS, this.tokens.expiresAt - Date.now() - TOKEN_RENEW_AHEAD_MS);
      renew = setTimeout(() => {
        renew = null;
        if (closed || ws?.readyState !== 1) return;
        // A retry, but renewed meanwhile (a request's 401 refreshed in this tab): a refresh would only rotate again.
        if (failures > 0 && this.tokens && this.tokens.expiresAt - Date.now() - TOKEN_RENEW_AHEAD_MS > TOKEN_RENEW_MIN_MS) { armRenew(); return; }
        // refresh() -> save() -> onToken sends the frame; a failure (offline) is tried again with backoff, and 4004 covers the rest.
        void this.refresh().then(() => 0, () => failures + 1).then((f) => { if (!closed && ws?.readyState === 1) armRenew(f); });
      }, wait);
    };
    const clearSocketTimers = () => {
      cancelPendingOpen();
      if (ping) { clearInterval(ping); ping = null; }
      if (repeat) { clearInterval(repeat); repeat = null; }
      if (renew) { clearTimeout(renew); renew = null; }
    };
    const stop = () => {
      closed = true;
      if (timer) clearTimeout(timer);
      clearSocketTimers();
      reportDown(true);
      this.tokenListeners.delete(onToken);
      handlers.onState?.("closed");
    };
    let opening = false;
    const open = async () => {
      if (opening) return;
      opening = true;
      try { await dial(); } finally { opening = false; }
    };
    const dial = async () => {
      timer = null;
      if (closed) return;
      if (!this.tokens) { stop(); return; }
      handlers.onState?.("connecting");
      if (forceRefresh) {
        forceRefresh = false;
        try { await this.refresh(); } catch { /* a dead session clears below; a network error retries */ }
        if (closed) return;
        if (!this.tokens) { stop(); return; }
      }
      let tok: string | null = null;
      try { tok = await this.accessToken(); } catch { /* retry below */ }
      if (closed) return;
      if (!tok) { if (!this.tokens) stop(); else schedule(); return; }
      // Token goes in Sec-WebSocket-Protocol (the edge echoes "bearer"), never in the URL, so it can't end up in
      // proxy logs or browser console errors.
      const url = this.opts.edgeUrl.replace(/^http/, "ws") + "/v1/connect";
      const sock = new WS(url, ["bearer", tok]);
      ws = sock;
      let opened = false;
      let ended = false;
      let lastRx = 0;
      let announce: ((o: { reconnect: boolean; downMs: number }) => void) | null = null;
      const end = (code?: number) => {
        if (ended) return;
        ended = true;
        clearSocketTimers();
        reportDown(closed);
        if (closed) return;
        if (opened && !downSince) downSince = Date.now();
        handlers.onState?.("closed");
        if (code === 4003) {
          // Signed out on the server. Don't clear blindly: another tab may already hold newer tokens (refresh adopts them),
          // so the probe decides; a session that still works reconnects.
          lastProbe = Date.now();
          void this.probeSession().then(() => { if (closed) return; if (!this.tokens) stop(); else schedule(); });
          return;
        }
        if (code === 4004) forceRefresh = true;
        if (!opened && ++unopened >= 2 && Date.now() - lastProbe >= 30_000) {
          lastProbe = Date.now();
          void this.probeSession().then(() => { if (!this.tokens) stop(); else schedule(); });
          return;
        }
        schedule();
      };
      sock.onopen = () => {
        opened = true;
        attempt = 0;
        unopened = 0;
        lastRx = Date.now();
        foreground = null; // read afresh: the app may have gone to the background while the socket was down
        sendPresence();
        handlers.onState?.("open");
        const reconnect = opens++ > 0;
        const downMs = reconnect && downSince ? Date.now() - downSince : 0;
        downSince = 0;
        seqs.reset();
        announce = (o: { reconnect: boolean; downMs: number }) => {
          cancelPendingOpen();
          if (o.reconnect) {
            try { handlers.onReconnect?.({ downMs: o.downMs }); } catch { /* a listener's bug must not break the socket */ }
          }
          live = true;
          dropped = false;
          this.events.socketOpened(o); // listeners are isolated inside
        };
        cancelPendingOpen();
        if (reconnect) pendingOpen = { reconnect, downMs, timer: setTimeout(() => { if (pendingOpen) announce?.(pendingOpen); }, SUBSCRIBED_WAIT_MS) };
        ping = setInterval(() => {
          if (sock.readyState !== 1) return;
          // No pong (or anything else) for two beats: the connection is dead although no close ever arrived (sleep, a
          // dropped NAT mapping). A browser can take a minute to notice by itself: drop it and reconnect now.
          if (Date.now() - lastRx >= 2 * SOCKET_PING_MS) {
            sock.onclose = null; sock.onmessage = null; sock.onerror = null;
            try { sock.close(); } catch { /* already gone */ }
            end();
            return;
          }
          sock.send(JSON.stringify({ ch: "ping", kind: "ping" }));
        }, SOCKET_PING_MS);
        if (handlers.viewing) {
          repeat = setInterval(() => { if (isFg() && Date.now() - lastPresence >= VIEWING_REPEAT_MS - 1_000) sendPresence(); }, VIEWING_REPEAT_MS);
        }
        armRenew();
        // The first open is announced at once (nothing to reload yet).
        if (!reconnect) announce({ reconnect, downMs });
      };
      sock.onmessage = (ev) => {
        lastRx = Date.now();
        let f: { ch?: unknown; kind?: unknown; body?: unknown } | null;
        try { f = JSON.parse(String(ev.data)); } catch { return; /* ignore bad frame */ }
        try { handlers.onFrame?.(f as { ch: string; kind: string; body?: unknown }); } catch { /* a handler's bug must not break the socket */ }
        // Typed subscribers (`client.events`) get every account event too; parse failures and listener bugs stay inside.
        if (!f || typeof f !== "object") return;
        if (f.ch === "events" && f.kind === "subscribed") {
          if (pendingOpen) announce?.(pendingOpen);
          return;
        }
        if (f.ch === "events") seqs.note((f as { seq?: unknown }).seq);
        if (f.ch === "events" && typeof f.kind === "string") this.events.dispatch(f.kind, f.body);
        else if (f.ch === "presence" && f.kind === "instance") {
          const status = f.body && typeof f.body === "object" ? (f.body as { status?: unknown }).status : undefined;
          if (typeof status === "string") this.events.instanceUpdated({ status });
        }
      };
      sock.onclose = (e) => end((e as { code?: number } | undefined)?.code);
      sock.onerror = () => { try { sock.close(); } catch { /* ignore */ } };
    };
    const schedule = () => {
      if (closed || timer) return;
      const delay = Math.min(30_000, 500 * 2 ** attempt++) * (0.75 + Math.random() * 0.5);
      timer = setTimeout(() => void open(), delay);
    };
    void open();
    return {
      send: (frame: { ch: string; kind: string; body?: unknown; id?: string }) => ws?.readyState === 1 && ws.send(JSON.stringify(frame)),
      /** The app went to the front / the background. With `handlers.viewing`, the frame also says which chat is on screen. */
      setForeground: (fg: boolean) => { foreground = fg; return sendPresence(); },
      /** The open chat changed (contract D): say so now instead of at the next repeat. No-op without `handlers.viewing`. */
      viewingChanged: () => (handlers.viewing ? sendPresence() : false),
      /** Skip the reconnect wait and try now (a "Retry now" button, the network coming back). No-op while connected. */
      retryNow: () => {
        if (closed || opening || ws?.readyState === 1 || ws?.readyState === 0) return;
        if (timer) { clearTimeout(timer); timer = null; }
        attempt = 0;
        void open();
      },
      close: () => { closed = true; if (timer) clearTimeout(timer); clearSocketTimers(); this.tokenListeners.delete(onToken); reportDown(true); ws?.close(); },
    };
  }
}
