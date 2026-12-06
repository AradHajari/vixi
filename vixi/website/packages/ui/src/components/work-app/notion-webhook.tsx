"use client";
// Notion live updates for one source: Notion's webhook handshake sends a verification token to our URL, and anyone who
// knows the URL could send one too. So a token is only a candidate until the admin confirms the one Notion accepted
// (control: /v1/sources/:id/webhook/notion). Polling keeps the source fresh meanwhile.
import { useEffect, useState } from "react";
import type { NotionWebhookState, Source } from "@hermes/protocol";
import { errorMessage } from "../../lib/hermes";
import { useT } from "../i18n/provider";
import { Glyph } from "./glyphs";
import { Btn, CopyField, Drawer, Pill, ago, useAction } from "./kit";
import { useWork } from "./org";
import { newestFirst, notionHookView } from "./notion-webhook-logic";

export function NotionWebhookStatus({ src }: { src: Source }) {
  const t = useT("app.work.notionHook");
  const { client } = useWork();
  const [state, setState] = useState<NotionWebhookState | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => client.work.notionWebhook(src.id).then((s) => { if (live) setState(s); }, () => { /* the row still works without it */ });
    void load();
    // While the drawer is open and nothing is confirmed, tokens can arrive any moment.
    const timer = open && !state?.verified ? setInterval(load, 3000) : undefined;
    return () => { live = false; if (timer) clearInterval(timer); };
  }, [client, src.id, open, state?.verified]);
  if (!state) return null;
  const view = notionHookView(state);
  return (
    <>
      {view === "on" ? (
        <Pill tone="ok" icon="check" data-testid="notion-hook-on">{t("on")}</Pill>
      ) : view === "pending" ? (
        <div className="banner banner-warn order-last w-full basis-full" role="status" data-testid="notion-hook-pending">
          <Glyph name="alert" className="size-4" />
          <span className="banner-text">{t("pendingBanner")}</span>
          <Btn size="sm" kind="primary" onClick={() => setOpen(true)} data-testid="notion-hook-review">{t("review")}</Btn>
        </div>
      ) : (
        <button type="button" className="badge" onClick={() => setOpen(true)} data-testid="notion-hook-setup"><Glyph name="bolt" className="size-3" />{t("setUp")}</button>
      )}
      <NotionWebhookDrawer open={open} onClose={() => setOpen(false)} src={src} state={state} onState={setState} />
    </>
  );
}

function NotionWebhookDrawer({ open, onClose, src, state, onState }: {
  open: boolean; onClose: () => void; src: Source; state: NotionWebhookState; onState: (s: NotionWebhookState) => void;
}) {
  const t = useT("app.work.notionHook");
  const { client, toast } = useWork();
  const { busy, run } = useAction();
  const fail = (e: unknown) => toast(typeof e === "string" ? e : errorMessage(e), "error");
  const confirm = (token: string) => run(`c${token}`, async () => {
    await client.work.confirmNotionWebhook(src.id, token);
    onState(await client.work.notionWebhook(src.id));
    toast(t("confirmed"), "success");
  }, fail);
  const reject = (token: string) => run(`r${token}`, async () => {
    onState(await client.work.rejectNotionWebhook(src.id, token));
    toast(t("rejected"));
  }, fail);
  return (
    <Drawer open={open} onClose={onClose} title={t("title")} sub={t("sub")} testid="notion-hook-drawer"
      footer={<button type="button" className="btn btn-ghost" onClick={onClose}>{t("close")}</button>}>
      {state.verified ? (
        <div className="space-y-3" data-testid="notion-hook-verified">
          <p className="flex items-center gap-2 text-sm font-medium"><span className="dot text-success" aria-hidden />{t("onTitle")}</p>
          <p className="text-sm text-muted">{state.verifiedAt ? t("onBody", { ago: ago(state.verifiedAt) }) : t("onBodyNoDate")}</p>
        </div>
      ) : (
        <ol className="space-y-5 text-sm">
          <li className="space-y-2">
            <p><span className="font-medium">{t("step1Title")}</span> {t("step1Body")}</p>
            <CopyField value={state.url} label={t("urlLabel")} testid="notion-hook-url" />
          </li>
          <li className="space-y-2">
            <p><span className="font-medium">{t("step2Title")}</span> {t("step2Body")}</p>
            {state.pending.length === 0 ? (
              <p className="flex items-center gap-2 text-muted" data-testid="notion-hook-waiting"><span className="dot wk-dot-live text-accent" aria-hidden />{t("waiting")}</p>
            ) : (
              <ul className="space-y-3" data-testid="notion-hook-tokens">
                {newestFirst(state).map((p) => (
                  <li key={p.token} className="card space-y-2.5 p-3" data-testid="notion-hook-token">
                    <p className="text-xs text-muted">{t("received", { ago: ago(p.at) })}</p>
                    <CopyField value={p.token} label={t("tokenLabel")} />
                    <div className="flex flex-wrap justify-end gap-2">
                      <Btn size="sm" kind="ghost" busy={busy === `r${p.token}`} disabled={!!busy} onClick={() => reject(p.token)} data-testid="notion-hook-reject">{t("reject")}</Btn>
                      <Btn size="sm" kind="primary" icon="check" busy={busy === `c${p.token}`} disabled={!!busy} onClick={() => confirm(p.token)} data-testid="notion-hook-confirm">{t("confirm")}</Btn>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </li>
          <li className="space-y-2">
            <p><span className="font-medium">{t("step3Title")}</span> {t("step3Body")}</p>
            {state.pending.length > 1 && <p className="banner banner-warn" data-testid="notion-hook-several"><Glyph name="alert" className="size-4" /><span className="banner-text">{t("several")}</span></p>}
            <p className="field-help">{t("safety")}</p>
          </li>
        </ol>
      )}
    </Drawer>
  );
}
