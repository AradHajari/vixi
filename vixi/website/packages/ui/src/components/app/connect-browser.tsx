"use client";
import Link from "../../platform/router";
import { useCallback, useEffect, useState } from "react";
import { isUpgradeRequired, requesterText, type PairInfo } from "@hermes/client";
import { browserName } from "../../lib/format";
import { errorMessage } from "../../lib/hermes";
import { useT } from "../i18n/provider";
import { Empty, ErrorBox, Orb, Spinner } from "../ui";
import { useApp } from "./app-root";
import { UpgradePrompt } from "./billing";
import { PairLimitPrompt } from "./pair-limit";
import { Icon } from "./icons";
import { DrawnCheck, PageFrame, PageHead } from "./pages-ui";
import "./connections.css";

type State =
  | { k: "loading" }
  | { k: "ready"; info: PairInfo }
  | { k: "approving"; info: PairInfo }
  | { k: "done"; info: PairInfo }
  | { k: "cancelled" }
  | { k: "invalid" }
  | { k: "error"; message: string; info?: PairInfo; upgrade?: boolean };

const CODE_RE = /^[A-Za-z2-9]{4}-?[A-Za-z2-9]{4}$/;

/** Where the code was requested from (GET /v1/nodes/pair/info `requester`; absent on older servers): "203.0.113.7 · Chrome on macOS". */
const requestedFrom = (info: PairInfo): string => requesterText(info.requester);

/** Approve a browser's (or computer's) pairing code in one click. Signed-in only; AppRoot sends others to sign in and back. */
export function ConnectBrowser({ code, name }: { code: string; name: string }) {
  const { client, bumpConnections } = useApp();
  const t = useT("app.connectBrowser");
  const common = useT("app.common");
  const nav = useT("app.nav");
  const [st, setSt] = useState<State>({ k: "loading" });

  const load = useCallback(async () => {
    if (!CODE_RE.test(code)) { setSt({ k: "invalid" }); return; }
    setSt({ k: "loading" });
    try {
      const info = await client.pairInfo(code);
      // A computer the plan has no room for: Upgrade or Replace now, not an Allow that can only fail.
      setSt(info.limit ? { k: "error", message: info.limit.message, info, upgrade: true } : { k: "ready", info });
    }
    catch (e) {
      const status = (e as { status?: number }).status;
      setSt(status === 404 || status === 400 ? { k: "invalid" } : { k: "error", message: errorMessage(e) });
    }
  }, [client, code]);
  useEffect(() => { void load(); }, [load]);

  async function allow(info: PairInfo) {
    setSt({ k: "approving", info });
    try { await client.approveNode(code); bumpConnections(); setSt({ k: "done", info }); }
    catch (e) {
      const status = (e as { status?: number }).status;
      setSt(status === 404 ? { k: "invalid" } : { k: "error", message: errorMessage(e), info, upgrade: isUpgradeRequired(e) });
    }
  }

  const info = "info" in st ? st.info : undefined;
  const isBrowser = (info?.platform ?? "browser") === "browser";
  const bname = browserName(info?.os ?? "chrome");
  const label = info?.name || name || (isBrowser ? bname : t("yourComputer"));
  const icon = !isBrowser ? "laptop" : info?.os === "safari" ? "safari" : info?.os && info.os !== "chrome" ? "browser" : "chrome";

  // Dead ends (bad link, cancelled, failure) are one centred state with a primary way out.
  const toConnections = <Link href="/app/connections" className="btn btn-primary">{t("goConnections")}</Link>;
  const framed = (node: React.ReactNode) => <PageFrame><PageHead title={nav("items.connections")} /><div className="mt-8 vx-fade">{node}</div></PageFrame>;
  if (st.k === "invalid") return framed(<div data-testid="connect-browser" data-state="invalid"><div className="card" data-testid="connect-invalid"><Empty icon={<Icon name="alert" />} title={t("invalidTitle")} action={toConnections}>{t("invalidBody")}</Empty></div></div>);
  if (st.k === "cancelled") return framed(<div data-testid="connect-browser" data-state="cancelled"><div className="card"><Empty icon={<Icon name="x" />} title={t("cancelledTitle")} action={toConnections}>{t("cancelledBody")}</Empty></div></div>);
  if (st.k === "error") {
    const retry = st.info ? () => allow(st.info!) : load;
    if (st.upgrade) {
      return framed(
        <div data-testid="connect-browser" data-state="error" className="mx-auto w-full max-w-[480px]">
          {st.info?.platform === "node"
            ? <div data-testid="connect-upgrade"><PairLimitPrompt message={st.message} code={code} onDone={() => { if (st.info) setSt({ k: "done", info: st.info }); }} /></div>
            : <ConnectFailure message={st.message} upgrade onRetry={retry} />}
        </div>,
      );
    }
    return framed(
      <div data-testid="connect-browser" data-state="error">
        <div className="card" role="alert"><Empty icon={<Icon name="alert" />} title={common("somethingWrong")} action={<button type="button" className="btn btn-primary" onClick={retry}>{common("retry")}</button>}>{st.message}</Empty></div>
      </div>,
    );
  }

  return framed(
    <section className="card mx-auto w-full max-w-[480px] p-6" data-testid="connect-browser" data-state={st.k} aria-live="polite">
      {st.k === "done" ? (
        <div className="cn-done" data-testid="connect-done">
          <DrawnCheck />
          <h2 className="cn-done-title">{t("connected", { name: isBrowser ? bname : label })}</h2>
          <p className="cn-done-text">{t(isBrowser ? "closeTabBrowser" : "closeTab")}</p>
          <Link href="/app/connections" className="btn btn-secondary mt-2">{t("goConnections")}</Link>
        </div>
      ) : (
        <>
          <div className="cn-pair" aria-hidden>
            <span className="tile tile-lg"><Orb size={24} /></span>
            <span className="cn-pair-line" />
            <span className="tile tile-lg"><Icon name={icon} /></span>
          </div>

          {st.k === "loading" && (
            <p className="cn-wait mt-6 !justify-start"><Spinner className="size-3.5" />{t("checking")}</p>
          )}

          {(st.k === "ready" || st.k === "approving") && (
            <div className="vx-fade">
              <h2 className="mt-6 font-display text-fs-20 font-[650] leading-[1.3] tracking-[-0.02em]">{t(isBrowser ? "allowBrowser" : "allowComputer", { name: label })}</h2>
              <p className="mt-2 text-fs-14 leading-5 text-muted">{t.rich(isBrowser ? "codeBrowser" : "codeComputer", { code: () => <span className="font-mono text-text">{code.toUpperCase()}</span> })}</p>
              {isBrowser ? (
                <ul className="cn-list mt-5">
                  <Can icon="browser">{t("canTabs")}</Can>
                  <Can icon="external">{t("canSwitch")}</Can>
                  <Can icon="edit">{t("canType")}</Can>
                  <Can icon="shield">{t("canPause")}</Can>
                </ul>
              ) : (
                <ul className="cn-list mt-5">
                  <Can icon="terminal">{t("canRun")}</Can>
                  <Can icon="shield">{t("canRemove")}</Can>
                </ul>
              )}
              <div className="cn-warn mt-5" data-testid="connect-warning">
                <p className="flex items-start gap-2.5 font-medium"><Icon name="alert" className="mt-px size-4 shrink-0 text-warn" />{t("onlyIfYou")}</p>
                {requestedFrom(st.info) && <p className="mt-1.5 ps-[26px] text-muted" data-testid="connect-requester">{t("requestedFrom", { where: requestedFrom(st.info) })}</p>}
              </div>
              <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button type="button" className="btn btn-ghost" disabled={st.k === "approving"} onClick={() => { setSt({ k: "cancelled" }); void client.denyPairing(code).catch(() => undefined); }}>{common("cancel")}</button>
                <button type="button" className="btn btn-primary" disabled={st.k === "approving"} onClick={() => allow(st.info)} autoFocus>
                  {st.k === "approving" && <Spinner />}{t("allow")}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>,
  );
}

/** The plan limit (403 upgrade_required) is an Upgrade note, not a red error with a Retry that can never work. */
export function ConnectFailure({ message, upgrade, onRetry }: { message: string; upgrade?: boolean; onRetry: () => void }) {
  if (upgrade) return <div data-testid="connect-upgrade"><UpgradePrompt feature="multipleComputers" message={message} /></div>;
  return <ErrorBox onRetry={onRetry}>{message}</ErrorBox>;
}

function Can({ icon, children }: { icon: string; children: React.ReactNode }) {
  return <li><Icon name={icon} className="" />{children}</li>;
}
