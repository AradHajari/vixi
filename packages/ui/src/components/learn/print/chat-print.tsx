"use client";
// Chat → PDF (education contract §4 "Export chat"): the transcript as a print view, math rendered by KaTeX, graphs
// drawn (their controls hidden on paper), study cards as their titles.
import { useSearchParams } from "../../../platform/router";
import type { Session } from "@hermes/client";
import { useApp } from "../../app/app-root";
import { Markdown } from "../../app/markdown";
import { fromHistory, type UiMessage } from "../../../lib/chat";
import { sessionTitle } from "../../../lib/format";
import { ErrorBox } from "../../ui";
import { useLocale, useT } from "../../i18n/provider";
import { PrintView } from "../ui/print-view";
import { LoadingRows } from "../ui/primitives";
import { useLoad } from "../ui/hooks";

/** tavix links → "Quiz: Derivatives quiz" text for paper (live cards need a screen). `summary` names the kind. */
const flattenLinks = (md: string, summary: (kind: string, label: string) => string) => md.replace(/\[([^\]\n]*)\]\(tavix-([a-z]+):[^)\s]+\)/g, (_m, label: string, kind: string) => `**${summary(kind, label.trim() || kind)}**`);

export function ChatPrint({ id }: { id: string }) {
  const t = useT("app.learn.print.chat");
  const locale = useLocale();
  const { client, user } = useApp();
  const params = useSearchParams();
  const { data, error, reload } = useLoad<{ session: Session | null; messages: UiMessage[] }>(`chat:${id}`, async () => {
    const [session, h] = await Promise.all([client.session(id).catch(() => null), client.history(id)]);
    return { session, messages: fromHistory(h.messages, h.runs) };
  });
  const title = data ? sessionTitle(data.session ?? { title: null }) : t("title");
  const when = data?.session ? new Date(((data.session as { started_at?: number }).started_at ?? Date.now() / 1000) * 1000) : null;
  return (
    <PrintView title={title} backHref={`/app?s=${encodeURIComponent(id)}`} autoPrint={!!data && params.get("print") === "1"} testid="chat-print"
      subtitle={<>{t("subtitle")}{user.name ? ` · ${user.name}` : ""}{when ? ` · ${when.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" })}` : ""}</>}>
      {error && <ErrorBox onRetry={reload}>{error}</ErrorBox>}
      {!data && !error && <LoadingRows rows={4} />}
      {data && data.messages.length === 0 && <p className="text-sm text-muted">{t("empty")}</p>}
      {data && (
        <ol className="space-y-6" data-testid="transcript">
          {data.messages.map((m) => (
            <li key={m.id} className="print-avoid-break" data-role={m.role}>
              <p className="mb-1.5 text-fs-11 font-semibold uppercase tracking-wider text-faint-text">{m.role === "user" ? (user.name || t("you")) : "Vixi"}</p>
              {m.role === "user" ? (
                <div className="rounded-xl bg-surface-2 px-4 py-2.5 text-fs-15">
                  {m.content && <p className="whitespace-pre-wrap break-words">{m.content}</p>}
                  {m.attachments?.length ? <p className="mt-1 text-xs text-muted">{t("attached", { files: m.attachments.map((f) => f.name).join(", ") })}</p> : null}
                </div>
              ) : (
                <Markdown text={flattenLinks(m.content, (kind, label) => t("linkSummary", { kind: t(`kinds.${["quiz", "test", "deck", "notes", "plan", "set", "assignment"].includes(kind) ? kind : "other"}`), label }))} blocks cards={false} />
              )}
            </li>
          ))}
        </ol>
      )}
    </PrintView>
  );
}
