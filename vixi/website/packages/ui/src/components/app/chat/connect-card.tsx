"use client";
// Connect card (docs/qa/2026-10-29/fixes/connect-card-in-chat.md): a tool result asked for a connection
// (`connectors(action="connect")`, or connected_api on not_connected / 401 / a missing permission). The card runs the same
// connect flow as the Connections tab (useConnectFlow) and, once the connection is live, sends one continuation turn
// (`[connection google] connected Google as a@b.com`, shown as a chip) so Vixi picks the task up by itself.
// An ask with `access` (connections-scopes-telegram.md: accounts start read-only) is an Allow card for that one
// capability: it asks the provider for just that, the account keeps working meanwhile, and it continues the same way.
// One of the thread cards (.vc): app icon + title + reason, one ink button at the end of the row; connecting and
// connected crossfade into the same cell.
import { useCallback, useEffect, useRef, useState } from "react";
import { connectContinuedKey, connectIsLive, connectLineText, connectRenewed, connectSawOffKey, shouldContinue } from "@hermes/protocol";
import { brandCopy } from "../../../lib/format";
import { connectionChangedAt, useConnections } from "../../../lib/connections";
import { useRouter } from "../../../platform/router";
import { useT } from "../../i18n/provider";
import { Spinner, cx } from "../../ui";
import { ConnIcon, useConnectFlow } from "../connect-flow";
import { useLiveActions, useLiveIndex } from "./live/context";
import { isLinkReconnect, reconnectSub } from "./connect-reason";
import { useBrowserPresence } from "../browser-presence";
import { UiGlyph } from "./tool-icons";

const NO_LINK = { kind: "oauth", state: "not_connected" } as const;
const readMark = (key: string): boolean => { try { return localStorage.getItem(key) === "1"; } catch { return false; } };
const writeMark = (key: string) => { try { localStorage.setItem(key, "1"); } catch { /* private mode: the ref still guards */ } };

export function ConnectCard({ callId }: { callId: string }) {
  const t = useT("app.chat.connect");
  const ta = useT("app.connections.access");
  const info = useLiveIndex().connect.get(callId);
  const actions = useLiveActions();
  const router = useRouter();
  const { list } = useConnections();
  const flow = useConnectFlow({ inlineOAuth: true });
  const ask = info?.ask;
  const key = info?.key ?? callId;
  const c = ask ? list?.find((x) => x.id === ask.id) ?? null : null;
  const name = c?.name ?? ask?.name ?? "";
  // With `access`, the ask is for one capability on an account that is connected all along: "off" until that one is on.
  const access = ask?.access;
  const capOff = !!access && !!c && !c.access?.find((a) => a.id === access)?.on;
  const missingScopes = c?.needsReconnect ? Math.max(1, c.missingScopes?.length ?? 0) : 0;
  // A Chrome / Safari link asked to reconnect: any paired browser online now settles it. A re-installed extension is a new
  // browser device, so the one the ask named may be offline for good while its replacement is online; that must not show Reconnect.
  const link = !!ask && isLinkReconnect(c?.kind, ask.id);
  const presence = useBrowserPresence(c ?? NO_LINK);
  const linkOnline = link && presence.browsers.some((b) => b.online);
  const linkStale = link && presence.stale;
  const off = !!c && (c.state !== "connected" || missingScopes > 0 || capOff || linkStale);
  const allowing = !!access && c?.state === "connected";

  // Seen the connection off, or a sign-in for it land after the call: only then may the card continue by itself (no
  // retry loop), and only then does a Reconnect / Allow more access ask count as fixed (connectIsLive).
  const [sawOff, setSawOff] = useState(() => readMark(connectSawOffKey(key)));
  const markOff = useCallback(() => { setSawOff(true); writeMark(connectSawOffKey(key)); }, [key]);
  const changedAt = ask ? connectionChangedAt(ask.id) : null;
  const renewed = connectRenewed({ sawOff, changedAt, calledAt: info?.calledAt ?? null });
  useEffect(() => { if ((off || renewed) && !sawOff) markOff(); }, [off, renewed, sawOff, markOff]);
  const live = !!ask && !!c && (connectIsLive({
    need: ask.need, connected: c.state === "connected" && !capOff && !linkStale, missingScopes, sawOff, changedAt, calledAt: info?.calledAt ?? null,
  }) || (linkOnline && c.state === "connected" && ask.need === "reconnect"));
  const sentRef = useRef(readMark(connectContinuedKey(key)));
  const [sent, setSent] = useState(sentRef.current);

  const decision = info && c ? shouldContinue({
    connected: live, missingScopes, latest: info.latest,
    turnIsLast: info.turnIsLast, laterUserTurn: info.laterUserTurn, busy: actions?.busy ?? true, calledAt: info.calledAt,
    now: Date.now(), alreadySent: sent, sawOff: renewed,
  }) : "none";
  const send = useCallback(() => {
    if (!ask || !actions || sentRef.current) return;
    if (!actions.send(connectLineText({ id: ask.id, name, account: c?.account }))) return; // busy: the effect retries
    sentRef.current = true; setSent(true); writeMark(connectContinuedKey(key));
  }, [ask, actions, name, c?.account, key]);
  useEffect(() => { if (decision === "send") send(); }, [decision, send]);

  if (!ask) return null;
  const oauth = flow.oauth?.id === ask.id ? flow.oauth : null;
  const unconfigured = !!c && (!c.configured || !!flow.notConfigured[c.id]);
  const elsewhere = c?.kind === "shop_install" || c?.kind === "device_only";
  const connecting = flow.busy === ask.id || (!!oauth && !oauth.abandoned);
  const permission = (c?.state === "connected" && !!c.needsReconnect) || (ask.need === "permission" && !live);
  const reconnect = !linkOnline && (c?.state === "needs_attention" || (ask.need === "reconnect" && !live));

  const accessLabel = access ? ta(access) : "";
  const title = live ? (access ? t("allowedTitle", { name }) : t("connected", { name }))
    : unconfigured ? name
    : connecting ? (allowing ? t("allowingTitle", { name }) : t("connecting", { name }))
    : allowing ? t("titleAccess", { access: accessLabel })
    : permission ? t("titlePermission", { name })
    : reconnect ? t("titleReconnect", { name })
    : t("titleConnect", { name });
  const sub = live ? (access ? t("allowedBody", { access: accessLabel }) : c?.account ? t("connectedAs", { account: c.account }) : null)
    : unconfigured ? t("unavailable")
    : connecting ? t("finishInWindow")
    : oauth?.abandoned ? t("abandoned")
    : allowing ? (ask.reason ?? t("accessBody", { name }))
    : permission ? t("permissionBody", { name })
    : reconnect ? reconnectSub(c?.kind, ask.id, ask.reason, { expired: t("expired"), browser: t("link.offline", { name }), computer: t("link.computer", { name }) })   // connect-reason.ts: a link says why or that it is offline; only a sign-in "expired"
    : ask.reason ?? (c ? brandCopy(c.unlocks.join(" · ")) : null);
  // No "saw it off" mark here: a Reconnect ask on a list that says connected would then read as fixed before the
  // sign-in even finished. The flow's own "connecting" patch and the `connection` event mark it (an Allow ask is
  // already marked: its capability is off).
  const start = () => { if (!c) return; if (elsewhere) router.push(`/app/connections?connect=${c.id}`); else void flow.connect(c, allowing ? { access } : {}); };
  const label = elsewhere ? t("openInConnections") : oauth?.abandoned ? t("tryAgain") : allowing ? t("allow") : permission ? t("allowMore") : reconnect ? t("reconnect") : t("connect");

  const state = live ? "connected" : connecting ? "connecting" : unconfigured ? "unavailable" : "ask";
  return (
    <div data-testid="connect-card" data-connection={ask.id} data-access={access} data-state={state} role="group" aria-label={title} className="card vc vx-rise">
      <div className="vc-head">
        <span className="shrink-0" aria-hidden>{c ? <ConnIcon c={c} size={32} /> : <span className="tile" />}</span>
        <div className="vc-head-text">
          <p className="vc-title truncate" data-testid="connect-title">{title}</p>
          {sub && <p className="vc-sub line-clamp-4" data-testid="connect-sub">{sub}</p>}
        </div>
        {/* The action cell: one button, the sign-in state, or the result; they crossfade in place. */}
        <div className="ct-stack shrink-0 items-center justify-items-end">
          <div className={cx("flex items-center", state !== "ask" && "is-gone")}>
            {state === "ask" && <button type="button" className="btn btn-primary" disabled={!c} onClick={start} data-testid="connect-button">{label}</button>}
          </div>
          <div className={cx("flex items-center gap-2", !connecting && "is-off")}>
            {connecting && (oauth?.blocked
              ? <button type="button" className="btn btn-primary" onClick={oauth.retry} data-testid="connect-open">{t("openSignIn")}</button>
              : <Spinner className="size-4" label={t("connecting", { name })} />)}
            {connecting && oauth && <button type="button" className="btn btn-ghost btn-sm" onClick={oauth.cancel}>{t("cancel")}</button>}
          </div>
          <div className={cx("flex items-center", !live && "is-off")}>
            {live && (decision === "offer"
              ? <button type="button" className="btn btn-primary" onClick={send} data-testid="connect-continue">{t("continue")}</button>
              : <span className="tile tile-sm !rounded-full !bg-success-soft !text-success-text" aria-hidden><UiGlyph name="check" strokeWidth={2.2} /></span>)}
          </div>
        </div>
      </div>
      {live && sent && actions?.busy && (
        <div className="vc-body">
          <p className="vc-result" aria-live="polite" data-testid="connect-continuing"><Spinner className="size-4" />{t("continuing")}</p>
        </div>
      )}
      {flow.dialogs}
    </div>
  );
}
