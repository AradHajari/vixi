"use client";
import { getHost } from "../../platform/host";
import { openSafe } from "../../lib/safe-open";
import { approvePairCode, pairErrorMessage, takePairCode } from "../../lib/pair-confirm";
import { connectedCountOf, connectionRank, useConnections } from "../../lib/connections";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { isUpgradeRequired, type Connection } from "@hermes/client";
import { brandCopy } from "../../lib/format";
import { errorMessage } from "../../lib/hermes";
import { useT } from "../i18n/provider";
import { Empty, ErrorBox, Modal, Spinner, cx } from "../ui";
import { useApp } from "./app-root";
import { useBrowserPresence } from "./browser-presence";
import { ConnIcon, useConnectFlow } from "./connect-flow";
import { UpgradePrompt } from "./billing";
import { Icon } from "./icons";
import { PageFrame, PageHead, Section } from "./pages-ui";
import { AiSubscriptions, SUBSCRIPTION_AGENTS, matchesAgent } from "./agents/ai-subscriptions";
import { SiteLoginsModal } from "./site-logins";
import "./connections.css";
import { scrollBehavior } from "../../lib/motion";

export { QrCode } from "./connect-flow";

/** How the server keys a request (normalizeService): lower-case, single-spaced. */
const requestKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
const norm = (x: string) => x.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N} ]/gu, " ");

/** The category chips above the list. The server only groups shopping and social; the rest is sorted here by what the app is for. */
const FILTERS = ["all", "work", "messaging", "coding", "shopping", "social", "life", "devices"] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_OF: Record<string, Filter> = {
  telegram: "messaging", whatsapp: "messaging", telegram_account: "messaging", signal: "messaging", discord: "messaging",
  github: "coding", gitlab: "coding", claude_code: "coding", codex: "coding", custom_api: "coding",
  reddit: "social", x: "social", youtube: "social",
  spotify: "life", strava: "life", oura: "life", home_assistant: "life", readwise: "life",
  duffel: "shopping",
  computers: "devices", chrome: "devices", safari: "devices", payment_methods: "devices", site_logins: "devices",
};
const filterOf = (c: Connection): Filter => (c.category === "shopping" || c.category === "social" ? c.category : FILTER_OF[c.id] ?? (c.kind === "site_account" ? "shopping" : "work"));

export function Connections() {
  const { client, bumpConnections, toast } = useApp();
  const t = useT("app.connections");
  const common = useT("app.common");
  const { list, error, reload: load } = useConnections();
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- fresh on open, like before
  const [disconnecting, setDisconnecting] = useState<Connection | null>(null);
  const { connect, busy: connectBusy, notConfigured, dialogs } = useConnectFlow({ onDisconnect: setDisconnecting });
  const [disconnectBusy, setDisconnectBusy] = useState<string | null>(null);
  const [permissionsOf, setPermissionsOf] = useState<string | null>(null);
  const [sitesOpen, setSitesOpen] = useState(false);
  const busy = connectBusy ?? disconnectBusy;
  const [pairUpgrade, setPairUpgrade] = useState<string | null>(null);
  // UX-CONN-8: an app with no sign-in set up here reads "Coming soon" with a Request button (the connector request hub, I3).
  const [requested, setRequested] = useState<Set<string>>(new Set());
  const [requesting, setRequesting] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    client.connectorRequests().then((rows) => { if (live) setRequested(new Set(rows.map((r) => r.service))); }).catch(() => {});
    return () => { live = false; };
  }, [client]);
  const requestApp = async (c: Connection) => {
    setRequesting(c.id);
    try {
      await client.requestConnector({ service: c.name, reason: "Asked for from the Connections page" });
      setRequested((cur) => new Set(cur).add(requestKey(c.name)));
    } catch (e) { toast(errorMessage(e), "error"); } finally { setRequesting(null); }
  };
  const [q, setQ] = useState("");
  const query = useDeferredValue(q);
  const [filter, setFilter] = useState<Filter>("all");
  // A QR scanned from the desktop app opens /app/connections?pair=<code>: ask once, then approve that computer.
  // (While Vixi is asleep or in line this page is behind the gate: AppRoot takes the code then.)
  useEffect(() => {
    const code = takePairCode(window.location.pathname, window.location.search);
    if (!code) return;
    window.history.replaceState(null, "", window.location.pathname);
    void (async () => {
      try {
        const name = await approvePairCode(client, code);
        if (name === null) return;
        setPairUpgrade(null); toast(t("info.added", { name }), "success"); bumpConnections();
      } catch (e) { if (isUpgradeRequired(e)) setPairUpgrade(e instanceof Error ? e.message : ""); else toast(pairErrorMessage(e), "error"); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The website's "Connect automatically" opens the desktop app at /app/connections?auto=<id>: run this computer's own login right away.
  const autoRan = useRef(false);
  useEffect(() => {
    const host = getHost();
    const auto = new URLSearchParams(window.location.search).get("auto");
    if (autoRan.current || (auto !== "claude_code" && auto !== "codex") || !host.localLogin) return;
    autoRan.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    host.localLogin(auto).then((r) => client.completeConnection(auto, r.authJson ? { values: { "auth.json": r.authJson } } : { token: r.token ?? "" }))
      .then(() => { toast(t("toast.connected", { name: auto === "codex" ? "Codex" : "Claude Code" }), "success"); bumpConnections(); })
      .catch((e) => toast(errorMessage(e), "error"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A link from Telegram/WhatsApp or an email opens /app/connections?connect=<id>: scroll to that tile, highlight it and
  // focus its Connect button. The sign-in itself waits for a tap (a popup without a user gesture is blocked).
  // `&access=<capability>` (an Allow link) opens that account's Permissions sheet instead, where Allow is one tap.
  const [focusId, setFocusId] = useState<string | null>(null);
  const focusAccess = useRef<string | null>(null);
  useEffect(() => {
    const qs = new URLSearchParams(window.location.search);
    const id = qs.get("connect");
    if (id && /^[a-z0-9_]{1,40}$/.test(id)) {
      setFocusId(id);
      focusAccess.current = /^[a-z0-9_]{1,40}$/.test(qs.get("access") ?? "") ? qs.get("access") : null;
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);
  const focusDone = useRef(false);
  useEffect(() => {
    if (!focusId || !list || focusDone.current) return;
    const el = document.querySelector<HTMLElement>(`[data-testid="conn-${focusId}"]`);
    if (!el) return;
    focusDone.current = true;
    const c = list.find((x) => x.id === focusId);
    if (focusAccess.current && c?.state === "connected" && c.access?.length) setPermissionsOf(c.id);
    el.scrollIntoView({ block: "center", behavior: scrollBehavior() });
    el.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus({ preventScroll: true });
    const timer = setTimeout(() => setFocusId(null), 4000);
    return () => clearTimeout(timer);
  }, [focusId, list]);

  async function disconnect(c: Connection) {
    setDisconnecting(null);
    setDisconnectBusy(c.id);
    try {
      // WhatsApp lives on the instance: unlink the phone there first (best effort; control is the source of truth).
      if (c.id === "whatsapp") await client.whatsappUnlink().catch(() => {});
      if (c.id === "telegram_account") await client.telegramUnlink().catch(() => {});
      await client.disconnect(c.id); toast(t("toast.disconnected", { name: c.name })); bumpConnections();
    } catch (e) { toast(errorMessage(e), "error"); } finally { setDisconnectBusy(null); }
  }

  const unconfiguredOf = (c: Connection) => !c.configured || !!notConfigured[c.id];
  // Connected first, then the ones you can connect, then the ones this server can't offer yet. Stable within a group.
  const groups = useMemo(() => {
    if (!list) return null;
    const terms = norm(query).split(/\s+/).filter(Boolean);
    const hits = list.filter((c) => (filter === "all" || filterOf(c) === filter) && (!terms.length || terms.every((w) => norm(`${c.name} ${c.nameEn} ${c.unlocks.join(" ")} ${c.unlocksEn.join(" ")} ${c.account ?? ""}`).includes(w))));
    const rank = (c: Connection) => connectionRank(c, unconfiguredOf(c));
    // Store, food, ride and marketplace accounts (docs/SHOPPING.md) get their own section once not connected.
    const shop = (c: Connection) => c.category === "shopping";
    return {
      connected: hits.filter((c) => rank(c) === 0),
      available: hits.filter((c) => rank(c) === 1 && !shop(c)),
      shopping: hits.filter((c) => rank(c) === 1 && shop(c)),
      later: hits.filter((c) => rank(c) === 2),
      total: hits.length,
    };
  }, [list, query, filter, notConfigured]); // eslint-disable-line react-hooks/exhaustive-deps
  // The same rule as the Connected group (Computers and Chrome included), over the unfiltered list.
  const connectedCount = connectedCountOf(list, unconfiguredOf);
  // Only the categories this server has apps for.
  const filters = useMemo(() => { const have = new Set(list?.map(filterOf)); have.add("coding"); return FILTERS.filter((f) => f === "all" || have.has(f)); }, [list]); // "coding" always: the AI subscriptions group lives there
  // A deep link (?connect=<id>) must be able to find its app: drop any filter that would hide it.
  useEffect(() => { if (focusId) { setFilter("all"); setQ(""); } }, [focusId]);

  const props = (c: Connection) => ({
    c, unconfigured: unconfiguredOf(c), requested: requested.has(requestKey(c.name)), requesting: requesting === c.id, onRequest: () => void requestApp(c), busy: busy === c.id, focused: focusId === c.id,
    onConnect: () => connect(c), onDisconnect: () => setDisconnecting(c), onPermissions: () => setPermissionsOf(c.id), onManage: c.id === "site_logins" ? () => setSitesOpen(true) : c.kind === "extension" && c.state === "connected" ? () => void connect(c) : undefined, // a connected browser still needs a way to pair another one (or re-pair) with a code
  });
  const filtering = !!query.trim() || filter !== "all";
  // AI subscriptions (the coding agents on the paired computer): the top group, found by name, under All and Coding.
  const aiTerms = useMemo(() => norm(query).split(/\s+/).filter(Boolean), [query]);
  const aiShown = (filter === "all" || filter === "coding") && SUBSCRIPTION_AGENTS.some((id) => matchesAgent(id, aiTerms));

  return (
    <PageFrame wide>
      <PageHead
        title={t("title")}
        lead={t("description")}
        actions={list && <p className="text-fs-13 text-muted" aria-live="polite" data-testid="conn-count">{t("connectedCount", { connected: connectedCount, total: list.length })}</p>}
      />
      <div className="cn-bar">
        <label className="search">
          <Icon name="search" className="" />
          <span className="sr-only">{t("searchLabel")}</span>
          <input id="conn-search" type="search" placeholder={t("searchPlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
        </label>
        <div className="cn-chips" role="group" aria-label={t("filterLabel")} data-testid="conn-filters">
          {filters.map((f) => (
            <button key={f} type="button" className="chip chip-filter" aria-pressed={filter === f} data-testid={`conn-filter-${f}`} onClick={() => setFilter(f)}>{t(`filters.${f}`)}</button>
          ))}
        </div>
      </div>
      {error && <div className="mt-6"><ErrorBox onRetry={load}>{error}</ErrorBox></div>}
      {pairUpgrade !== null && <div className="card mt-6 p-4"><UpgradePrompt feature="multipleComputers" message={pairUpgrade} /></div>}
      <div data-testid="connections">
        {list === null && !error && (
          <div className="cn-grid mt-8" aria-busy="true" aria-label={t("loadingLabel")}>
            {Array.from({ length: 9 }, (_, i) => <AppSkeleton key={i} />)}
          </div>
        )}
        <AiSubscriptions terms={aiTerms} show={aiShown} />
        {groups && groups.total === 0 && !aiShown && (
          <div className="card mt-8 vx-fade" role="status">
            <Empty icon={<Icon name="search" />} title={query.trim() ? t("noMatch", { query: query.trim() }) : t("noMatchFilter")}
              action={filtering && <button type="button" className="btn btn-secondary" onClick={() => { setQ(""); setFilter("all"); }}>{t("showAll")}</button>} />
          </div>
        )}
        {groups && groups.connected.length > 0 && (
          <Section id="conn-connected" title={t("groups.connected")}>
            <div className="group">{groups.connected.map((c) => <ConnRow key={c.id} {...props(c)} />)}</div>
          </Section>
        )}
        {groups && ([["available", groups.available], ["shopping", groups.shopping], ["later", groups.later]] as const).map(([group, items]) => items.length > 0 && (
          <Section key={group} id={`conn-${group}`} title={t(`groups.${group}`)}>
            <div key={filter} className="cn-grid vx-stagger">{items.map((c) => <ConnApp key={c.id} {...props(c)} />)}</div>
          </Section>
        ))}
      </div>

      {dialogs}
      <SiteLoginsModal open={sitesOpen} onClose={() => setSitesOpen(false)} onAdd={() => { setSitesOpen(false); const c = list?.find((x) => x.id === "site_logins"); if (c) connect(c); }} />
      {permissionsOf && (() => {
        const c = list?.find((x) => x.id === permissionsOf);
        return c?.access?.length ? <AccessSheet c={c} busy={busy === c.id} onClose={() => setPermissionsOf(null)}
          onAllow={(access) => { setPermissionsOf(null); void connect(c, access ? { access } : {}); }} onDisconnect={() => { setPermissionsOf(null); setDisconnecting(c); }} /> : null;
      })()}
      <Modal
        open={!!disconnecting} size="sm" onClose={() => setDisconnecting(null)} title={t("disconnectTitle", { name: disconnecting?.name ?? "" })}
        description={disconnecting?.kind === "extension"
          ? t("disconnectExtension", { name: disconnecting.name })
          : disconnecting?.kind === "telegram_bot" ? `${t("disconnectAccount")} ${t("telegram.disconnectNote")}`
          : t("disconnectAccount")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setDisconnecting(null)}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" data-testid="conn-disconnect-confirm" onClick={() => disconnecting && disconnect(disconnecting)}>{t("disconnect")}</button>
        </>}
      />
    </PageFrame>
  );
}

function AppSkeleton() {
  return (
    <div className="card cn-app" aria-hidden>
      <span className="ui-skeleton size-11 flex-none rounded-[12px]" />
      <span className="cn-app-text grid gap-2"><span className="ui-skeleton block h-3.5 w-28 max-w-full rounded-[6px]" /><span className="ui-skeleton block h-3 w-44 max-w-full rounded-[6px]" /></span>
    </div>
  );
}

interface ConnProps {
  c: Connection; unconfigured: boolean; requested: boolean; requesting: boolean; onRequest: () => void; busy: boolean; focused?: boolean;
  onConnect: () => void; onDisconnect: () => void; onPermissions: () => void; onManage?: () => void;
}

/** An app you can connect: one compact card. Tile, name, one line of what it unlocks, one quiet action. */
function ConnApp({ c, unconfigured, requested, requesting, onRequest, busy, focused, onConnect }: ConnProps) {
  const t = useT("app.connections");
  const deviceOnly = c.kind === "device_only";
  const what = deviceOnly ? t("deviceOnly") : brandCopy(c.unlocks.join(" · "));
  return (
    <article aria-label={c.name} data-testid={`conn-${c.id}`} data-state={c.state} data-unconfigured={unconfigured ? "true" : undefined} data-focused={focused || undefined} className="card cn-app">
      <ConnIcon c={c} dim={unconfigured} />
      <div className="cn-app-text">
        <div className="cn-app-name">
          <h3>{c.name}</h3>
          {/* Its section already says "not available yet": the state is there for screen readers, not as 40 badges. */}
          {unconfigured && <span className="sr-only" data-testid="conn-coming-soon">{t("comingSoon")}</span>}
          {!unconfigured && c.state === "connecting" && <span className="badge badge-accent flex-none vx-fade">{t("state.connecting")}</span>}
        </div>
        <span className="cn-app-desc" title={what}>{what}</span>
        {!unconfigured && <span className="sr-only" data-testid="conn-state">{t(`state.${c.state}`)}</span>}
      </div>
      <div className="cn-app-end">
        {unconfigured ? (
          requested
            ? <span className="badge badge-success vx-pop" data-testid="conn-requested" role="status" title={t("requested")}><Icon name="check" className="size-3" />{t("requestedShort")}</span>
            : <button type="button" className="btn btn-secondary btn-sm" data-testid="conn-request" disabled={requesting} onClick={onRequest}>{requesting && <Spinner className="size-3" />}{t("requestApp")}</button>
        ) : deviceOnly ? null : c.state === "connecting" ? (
          // While a connect is in flight the dialog is the only surface: the card just shows it is busy.
          <span className="grid size-7 place-items-center text-muted" role="status" data-testid="conn-connecting"><Spinner className="size-3.5" /><span className="sr-only">{t("state.connecting")}</span></span>
        ) : (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onConnect}>{busy && <Spinner className="size-3" />}{t("connect")}</button>
        )}
      </div>
    </article>
  );
}

/** A connected account (or one that needs attention): a row with its state as a badge and its actions at the end. */
function ConnRow({ c, busy, focused, onConnect, onDisconnect, onPermissions, onManage }: ConnProps) {
  const t = useT("app.connections");
  const bot = c.kind === "telegram_bot" && c.account ? c.account.replace(/^@/, "") : null;
  const offline = useBrowserPresence(c).stale; // S9: a paired browser that is not linked right now
  const broken = c.state === "needs_attention" || offline;
  return (
    <article aria-label={c.name} data-testid={`conn-${c.id}`} data-state={offline ? "offline" : c.state} data-focused={focused || undefined} className="group-row cn-row vx-fade">
      <ConnIcon c={c} size={32} />
      <div className="pg-row-text">
        <div className="cn-app-name"><h3>{c.name}</h3><StateBadge c={c} offline={offline} /></div>
        <span className="group-detail truncate" data-testid="conn-account">{c.account || brandCopy(c.unlocks.join(" · "))}</span>
      </div>
      <div className="pg-row-end">
        {broken ? (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onConnect}>{busy && <Spinner className="size-3" />}{t("reconnect")}</button>
        ) : (
          <>
            {c.needsReconnect && (
              <button type="button" className="btn btn-secondary btn-sm" data-testid="conn-reconnect" disabled={busy} onClick={onConnect}
                title={c.missingScopes?.length ? t("missingScopes", { scopes: c.missingScopes.join(", ") }) : undefined}>
                {busy && <Spinner className="size-3" />}{t("reconnectPermissions")}
              </button>
            )}
            {bot && <button type="button" className="btn btn-secondary btn-sm" data-testid="conn-open-chat" onClick={() => openSafe(`https://t.me/${bot}`)}>{t("telegram.openChat")}</button>}
            {onManage && <button type="button" className="btn btn-secondary btn-sm" data-testid="conn-manage" disabled={busy} onClick={onManage}>{c.kind === "extension" ? t("manageBrowser") : t("siteLogins.manage")}</button>}
            {!!c.access?.length && (
              <button type="button" className="btn btn-secondary btn-sm" data-testid="conn-permissions" disabled={busy} onClick={onPermissions}>
                {busy && <Spinner className="size-3" />}{t("permissions")}
              </button>
            )}
          </>
        )}
        <button type="button" className="btn btn-ghost btn-sm" data-testid="conn-disconnect" disabled={busy} onClick={onDisconnect}>{t("disconnect")}</button>
      </div>
    </article>
  );
}

function StateBadge({ c, offline = false }: { c: Connection; offline?: boolean }) {
  const t = useT("app.connections");
  if (offline) return <span className="badge badge-warn flex-none" data-testid="conn-state" data-offline="true"><span aria-hidden className="dot" />{t("browser.offlineBadge")}</span>;
  if (c.state === "connected" && c.needsReconnect) return <span className="badge badge-warn flex-none" data-testid="conn-state">{t("needsPermissions")}</span>;
  // The user turned some read access off at consent: their choice, so neutral, never a warning.
  if (c.state === "connected" && c.limited) return <span className="badge flex-none" data-testid="conn-state" data-limited="true">{t("someAccessOff")}</span>;
  if (c.state === "needs_attention") return <span className="badge badge-warn flex-none" data-testid="conn-state">{t("state.needs_attention")}</span>;
  return <span className="badge badge-success flex-none" data-testid="conn-state"><span aria-hidden className="dot" />{t("state.connected")}</span>;
}

/**
 * What Vixi may do in one connected account: read access is on from the start, the rest is allowed one tap at a time.
 * Allow on a write row adds that capability; on a read row the user turned off at consent, it re-asks for the read set.
 */
function AccessSheet({ c, busy, onClose, onAllow, onDisconnect }: {
  c: Connection; busy: boolean; onClose: () => void; onAllow: (access?: string) => void; onDisconnect: () => void;
}) {
  const t = useT("app.connections");
  const common = useT("app.common");
  const items = c.access ?? [];
  const readOff = items.some((a) => !a.write && !a.on);
  return (
    <Modal open onClose={onClose} size="sm" title={t("accessSheet.title", { name: c.name })} description={t("accessSheet.description")}
      footer={<>
        <button type="button" className="btn btn-danger-outline me-auto" onClick={onDisconnect}>{t("disconnect")}</button>
        <button type="button" className="btn btn-primary" onClick={onClose}>{common("done")}</button>
      </>}>
      <ul className="group" data-testid="access-sheet">
        {items.map((a) => (
          <li key={a.id} className="group-row" data-testid={`access-${a.id}`} data-on={a.on}>
            {/* access.* are lowercase phrases ("write and send email") so they also read inside a sentence */}
            <span className="pg-row-text"><span className="group-title first-letter:uppercase">{t(`access.${a.id}`)}</span></span>
            <span className="pg-row-end">
              {a.on
                ? <span className="badge badge-success"><Icon name="check" className="size-3" />{t("accessSheet.on")}</span>
                : <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onAllow(a.write ? a.id : undefined)}>{busy && <Spinner className="size-3" />}{t("accessSheet.allow")}</button>}
            </span>
          </li>
        ))}
      </ul>
      <p className="field-help">{readOff ? t("accessSheet.offNote") : t("accessSheet.askNote")}</p>
    </Modal>
  );
}
