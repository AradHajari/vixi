import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Mark } from "@/components/logo";
import { Markdown } from "@/components/markdown";
import { filePreview, parseSnapshot, resolveShare, type ChatSnapshot } from "@/lib/shares";
import { ShareShell, Unavailable } from "./share-shell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Shared from Vixi",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const dateFmt = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
const timeFmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function ChatView({ chat, sharedAt, expiresAt }: { chat: ChatSnapshot; sharedAt: Date; expiresAt: Date | null }) {
  return (
    <ShareShell>
      <article aria-label="Shared chat" data-testid="share-chat">
        <h1 className="display text-[32px] sm:text-[40px] mb-2 break-words">{chat.title || "Shared chat"}</h1>
        <p className="muted text-[14px] mb-10">
          Shared {dateFmt.format(sharedAt)}
          {chat.model ? ` · ${chat.model}` : ""}
          {expiresAt ? ` · Link expires ${dateFmt.format(expiresAt)}` : ""}
        </p>
        <ol className="grid gap-8">
          {chat.messages.map((m, n) => ({ ...m, key: `${m.role}-${n}` })).map((m) =>
            m.role === "user" ? (
              <li key={m.key} className="flex justify-end" data-role="user">
                <div className="share-user max-w-[85%] rounded-[22px] bg-mist px-4 py-3">
                  <Markdown text={m.text} />
                </div>
              </li>
            ) : (
              <li key={m.key} className="flex gap-3" data-role="assistant">
                <span className="shrink-0 mt-1" aria-hidden="true">
                  <Mark size={22} />
                </span>
                <div className="min-w-0 flex-1">
                  {m.tools?.length ? (
                    <p className="flex flex-wrap gap-1.5 mb-2" aria-label="Tools used">
                      {[...new Set(m.tools)].map((t) => (
                        <span key={t} className="rounded-full border border-line px-2.5 py-0.5 text-[12px] muted">
                          {t}
                        </span>
                      ))}
                    </p>
                  ) : null}
                  <Markdown text={m.text} />
                  {m.at ? <p className="muted text-[12px] mt-2">{timeFmt.format(new Date(m.at))}</p> : null}
                </div>
              </li>
            ),
          )}
        </ol>
      </article>
    </ShareShell>
  );
}

function FileView({ token, title, mime, size, body, expiresAt }: { token: string; title: string; mime: string; size: number; body: Uint8Array; expiresAt: Date | null }) {
  const preview = filePreview(mime);
  const raw = `/s/${token}/raw`;
  const text = preview === "text" || preview === "markdown" ? Buffer.from(body.subarray(0, 512 * 1024)).toString("utf8") : "";
  return (
    <ShareShell>
      <article aria-label="Shared file" data-testid="share-file">
        <h1 className="display text-[32px] sm:text-[40px] mb-2 break-words">{title}</h1>
        <div className="flex flex-wrap items-center gap-3 mb-8">
          <p className="muted text-[14px]">
            {formatSize(size)}
            {expiresAt ? ` · Link expires ${dateFmt.format(expiresAt)}` : ""}
          </p>
          <span className="flex-1" />
          {preview === "pdf" || preview === "image" ? (
            <a className="btn btn-secondary" href={raw} target="_blank" rel="noopener noreferrer">
              Open
            </a>
          ) : null}
          <a className="btn btn-primary" href={`${raw}?download=1`} download>
            Download
          </a>
        </div>
        {preview === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element -- bytes from object storage, not a static asset
          <img src={raw} alt={title} className="max-w-full rounded-[18px] border border-line mx-auto" />
        ) : preview === "markdown" ? (
          <div className="card">
            <Markdown text={text} />
          </div>
        ) : preview === "text" ? (
          <pre className="card overflow-x-auto text-[13px] font-mono whitespace-pre-wrap break-words">{text}</pre>
        ) : (
          <div className="card text-center muted">No preview for this kind of file. Download it to open it.</div>
        )}
      </article>
    </ShareShell>
  );
}

export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const share = await resolveShare(token, { count: true });
  if (share.status === "not_found") notFound();
  if (share.status !== "ok") return <Unavailable expired={share.status === "expired"} />;
  const { row, body } = share;
  if (row.kind === "chat") {
    const chat = parseSnapshot(body);
    if (!chat) notFound();
    return <ChatView chat={{ ...chat, title: row.title || chat.title }} sharedAt={row.createdAt} expiresAt={row.expiresAt} />;
  }
  return <FileView token={token} title={row.title} mime={row.mime} size={row.size} body={body} expiresAt={row.expiresAt} />;
}
