"use client";
// New study set: from files (the existing upload pipeline), a link (web page or YouTube) or a typed topic.
import { useRouter } from "next/navigation";
import { useChatHref } from "@vixi/ui/components/learn/overlay/link";
import { studyHref } from "@vixi/ui/components/learn/overlay/target";
import { useRef, useState, type FormEvent } from "react";
import { formatBytes, type FileInfo } from "@hermes/client";
import type { Level } from "@hermes/protocol";
import { ErrorBox, Modal, Spinner, cx } from "@vixi/ui/components/ui";
import { useApp } from "@vixi/ui/components/app/app-root";
import { errorMessage } from "@vixi/ui/lib/hermes";
import { isYouTube, normalizeUrl } from "@vixi/ui/components/learn/lib";
import { LearnGlyph, TOOLS, pill, useEdu } from "@vixi/ui/components/learn/ui";

export type From = "files" | "link" | "topic";
interface Pending { key: string; file: File; sent: number; info?: FileInfo; error?: string }

const LEVELS: Array<{ v: Level | ""; label: string }> = [
  { v: "", label: "Any level" }, { v: "middle", label: "Middle school" }, { v: "high", label: "High school" },
  { v: "college", label: "College" }, { v: "grad", label: "Graduate" }, { v: "pro", label: "Professional" },
];

export function CreateSetModal({ open, onClose, initialFrom = "files" }: { open: boolean; onClose: () => void; initialFrom?: From }) {
  const { client } = useApp();
  const edu = useEdu();
  const router = useRouter();
  const chatHref = useChatHref();
  const [from, setFrom] = useState<From>(initialFrom);
  const [title, setTitle] = useState("");
  const [subject, setSubject] = useState("");
  const [level, setLevel] = useState<Level | "">("");
  const [url, setUrl] = useState("");
  const [topic, setTopic] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const addFiles = (list: File[]) => {
    const items = list.map((file) => ({ key: `f${++seq.current}`, file, sent: 0 }));
    setFiles((f) => [...f, ...items]);
    if (!title.trim() && list[0]) setTitle(list[0].name.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " "));
    for (const it of items) {
      client.uploadFile({ name: it.file.name, size: it.file.size, mime: it.file.type || undefined, data: it.file }, {
        onProgress: (sent) => setFiles((f) => f.map((x) => (x.key === it.key ? { ...x, sent } : x))),
      }).then(
        (info) => setFiles((f) => f.map((x) => (x.key === it.key ? { ...x, info, sent: it.file.size } : x))),
        (e) => setFiles((f) => f.map((x) => (x.key === it.key ? { ...x, error: errorMessage(e) } : x))),
      );
    }
  };

  const link = normalizeUrl(url);
  const uploading = files.some((f) => !f.info && !f.error);
  const ready = from === "files" ? files.some((f) => f.info) && !uploading : from === "link" ? !!link : topic.trim().length > 2;
  const name = title.trim() || (from === "topic" ? topic.trim().slice(0, 60) : from === "link" && link ? new URL(link).hostname.replace(/^www\./, "") : "");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy || !name) return;
    setBusy(true); setError(null);
    try {
      const set = await edu.createSet({ title: name, subject: subject.trim() || undefined, level: level || null });
      if (from === "files") {
        for (const f of files) if (f.info) await edu.addSource(set.id, { kind: "file", ref: f.info.id, title: f.info.name });
      } else if (from === "link" && link) {
        await edu.addSource(set.id, { kind: isYouTube(link) ? "youtube" : "url", ref: link, title: link.replace(/^https?:\/\/(www\.)?/, "").slice(0, 120) });
      } else {
        await edu.addSource(set.id, { kind: "topic", ref: topic.trim(), title: topic.trim().slice(0, 120) });
      }
      onClose();
      router.push(chatHref(studyHref(`set:${set.id}`)));
    } catch (err) {
      setError(errorMessage(err));
    } finally { setBusy(false); }
  }

  const tabs: Array<{ k: From; label: string; glyph: string }> = [
    { k: "files", label: "Files", glyph: "upload" }, { k: "link", label: "Link", glyph: "link" }, { k: "topic", label: "Topic", glyph: "type" },
  ];
  return (
    <Modal open={open} onClose={() => !busy && onClose()} title="New study set" description="Vixi builds notes, flashcards, quizzes and a plan from what you add." size="md"
      footer={<>
        <button type="button" className={pill("ghost")} onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" form="create-set" className={pill("primary")} disabled={!ready || busy || !name} data-testid="create-set-submit">
          {busy && <Spinner className="size-3.5" />}Create set
        </button>
      </>}>
      <form id="create-set" onSubmit={submit} className="space-y-4" data-testid="create-set">
        <div role="tablist" aria-label="Start from" className="grid grid-cols-3 gap-1 rounded-full border border-border bg-surface-2 p-1">
          {tabs.map((t) => (
            <button key={t.k} type="button" role="tab" aria-selected={from === t.k} onClick={() => setFrom(t.k)}
              className={cx("inline-flex items-center justify-center gap-1.5 rounded-full py-1.5 text-sm transition", from === t.k ? "bg-surface font-medium text-text shadow-sm" : "text-muted hover:text-text")}>
              <LearnGlyph name={t.glyph} className="size-4" />{t.label}
            </button>
          ))}
        </div>

        {from === "files" && (
          <div>
            <input ref={picker} type="file" multiple hidden data-testid="set-file-input" accept=".pdf,.ppt,.pptx,.doc,.docx,.txt,.md,image/*,audio/*,video/*"
              onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
            <button type="button" onClick={() => picker.current?.click()}
              onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); addFiles(Array.from(e.dataTransfer.files)); }}
              className={cx("flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-border px-4 py-7 text-center transition hover:border-border-strong", TOOLS.notes.soft)}>
              <LearnGlyph name="upload" className={cx("size-6", TOOLS.notes.fg)} />
              <span className="text-sm font-medium">Drop PDFs, slides, docs, photos or recordings</span>
              <span className="text-xs text-muted">or click to choose files</span>
            </button>
            {files.length > 0 && (
              <ul className="mt-3 space-y-1.5" aria-label="Files">
                {files.map((f) => (
                  <li key={f.key} className="flex items-center gap-2 rounded-xl border border-border bg-surface-2 px-3 py-2 text-sm">
                    <LearnGlyph name="notes" className="size-4 shrink-0 text-muted" />
                    <span className="min-w-0 flex-1 truncate">{f.file.name}</span>
                    <span className={cx("shrink-0 text-xs", f.error ? "text-danger" : "text-faint")}>
                      {f.error ? "Failed" : f.info ? formatBytes(f.file.size) : f.sent >= f.file.size ? "Finishing…" : `${Math.min(99, Math.floor((f.sent / Math.max(1, f.file.size)) * 100))}%`}
                    </span>
                    <button type="button" className="btn btn-ghost size-6 rounded-md p-0" aria-label={`Remove ${f.file.name}`} onClick={() => setFiles((l) => l.filter((x) => x.key !== f.key))}>
                      <LearnGlyph name="x" className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {from === "link" && (
          <div>
            <label htmlFor="set-url" className="label">Web page or YouTube link</label>
            <input id="set-url" className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" inputMode="url" autoComplete="off" />
            {url && !link && <p className="mt-1.5 text-xs text-danger">That doesn't look like a link.</p>}
            {link && isYouTube(link) && <p className="mt-1.5 text-xs text-muted">Vixi reads the transcript of the video.</p>}
          </div>
        )}
        {from === "topic" && (
          <div>
            <label htmlFor="set-topic" className="label">What do you want to learn?</label>
            <textarea id="set-topic" className="input min-h-24 resize-y" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. The causes of World War I, for my history exam" />
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label htmlFor="set-title" className="label">Title</label>
            <input id="set-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={name || "Biology: Photosynthesis"} />
          </div>
          <div>
            <label htmlFor="set-subject" className="label">Subject <span className="font-normal text-faint">(optional)</span></label>
            <input id="set-subject" className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Biology" />
          </div>
          <div>
            <label htmlFor="set-level" className="label">Level</label>
            <select id="set-level" className="input" value={level} onChange={(e) => setLevel(e.target.value as Level | "")}>
              {LEVELS.map((l) => <option key={l.v} value={l.v}>{l.label}</option>)}
            </select>
          </div>
        </div>
        {error && <ErrorBox>{error}</ErrorBox>}
      </form>
    </Modal>
  );
}
