"use client";
// Ask: cited, permission-safe answers. [n] citations → source chips (owner, updated). Restricted hints never reveal
// content: they name the owner and offer an access request. Good answers can be saved as verified answers.
import { useSearchParams } from "../../platform/router";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { AnswerResult, Citation, RestrictedHint, Space } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { Modal, cx } from "../ui";
import { Glyph } from "./glyphs";
import { Btn, CLASS_LABEL, Field, PROVIDER, Pill, ago, useLoad } from "./kit";
import { useWork } from "./org";
import { useT } from "../i18n/provider";
import type { Translator } from "../../lib/i18n/format";

interface Turn { id: number; question: string; answer: AnswerResult | null; error: string | null }

export function AskPage() {
  const t = useT("app.work.ask");
  const suggestions = t.raw<string[]>("suggestions");
  const { client, cur, can } = useWork();
  const params = useSearchParams();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const seq = useRef(0);
  const asked = useRef(false);

  async function ask(q: string) {
    const question = q.trim();
    if (!question || busy) return;
    const id = ++seq.current;
    setTurns((ts) => [...ts, { id, question, answer: null, error: null }]);
    setText("");
    setBusy(true);
    try {
      const answer = await client.work.answer(question);
      setTurns((ts) => ts.map((x) => (x.id === id ? { ...x, answer } : x)));
    } catch (e) {
      setTurns((ts) => ts.map((x) => (x.id === id ? { ...x, error: errorMessage(e) } : x)));
    } finally { setBusy(false); input.current?.focus(); }
  }

  useEffect(() => {
    const q = params?.get("q");
    if (q && !asked.current) { asked.current = true; void ask(q); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [turns]);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, el.scrollHeight)}px`;
  }, [text]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="wk-scroll" aria-live="polite">
        <div className="page !pb-8">
          {turns.length === 0 ? (
            <div className="vx-rise pt-[6vh] text-center">
              <span className="tile tile-lg mx-auto"><Glyph name="ask" /></span>
              <h1 className="page-title mt-4">{t("title", { org: cur.org.name })}</h1>
              <p className="page-lead mx-auto">{t("lede")}</p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {suggestions.map((s) => <button key={s} type="button" className="btn btn-secondary btn-sm" onClick={() => void ask(s)}>{s}</button>)}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-8">
              {turns.map((turn) => <TurnView key={turn.id} turn={turn} canSave={can("chat.personal")} onRetry={() => void ask(turn.question)} />)}
            </div>
          )}
        </div>
      </div>
      <div className="px-[var(--gutter)] pb-[max(12px,env(safe-area-inset-bottom))] pt-2">
        <form className="mx-auto w-full max-w-[var(--col)]" onSubmit={(e) => { e.preventDefault(); void ask(text); }}>
          <div className="wk-composer">
            <label htmlFor="ask-input" className="sr-only">{t("inputLabel")}</label>
            <textarea id="ask-input" ref={input} rows={1} value={text} placeholder={t("placeholder", { org: cur.org.name })} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void ask(text); } }} />
            <button type="submit" className="wk-send" aria-label={t("askButton")} title={t("askButton")} disabled={!text.trim() || busy}><Glyph name="up" className="size-[18px]" /></button>
          </div>
          <p className="mt-2 text-center text-xs text-faint-text">{t("footnote")}</p>
        </form>
      </div>
    </div>
  );
}

function TurnView({ turn, canSave, onRetry }: { turn: Turn; canSave: boolean; onRetry: () => void }) {
  const t = useT("app.work.ask");
  const common = useT("app.common");
  const [active, setActive] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const a = turn.answer;
  return (
    <article className="flex flex-col gap-3" data-testid="answer-turn">
      <p className="wk-bubble">{turn.question}</p>
      {!a && !turn.error && <p className="text-sm"><span className="wk-thinking">{t("searching")}</span></p>}
      {turn.error && <div className="error-box" role="alert"><span>{turn.error}</span><button type="button" className="font-medium underline" onClick={onRetry}>{common("retry")}</button></div>}
      {a && (
        <div className="vx-rise flex flex-col gap-4" data-testid="answer">
          {(a.verifiedAnswerId || a.confidence < 0.5) && (
            <div className="flex flex-wrap gap-1.5">
              {a.verifiedAnswerId && <Pill tone="ok" icon="verified">{t("verified")}</Pill>}
              {a.confidence < 0.5 && a.citations.length > 0 && <Pill tone="warn" icon="info">{t("notSure")}</Pill>}
            </div>
          )}
          <div className="wk-answer">{renderAnswer(a.answer_md, active, (n) => setActive((x) => (x === n ? null : n)), t)}</div>
          {a.conflictNote && <p className="banner"><Glyph name="alert" className="text-warn" />{a.conflictNote}</p>}
          {a.citations.length > 0 && (
            <div>
              <p className="text-xs font-medium text-faint-text mb-2">{t("sources")}</p>
              <ol className="grid gap-2 sm:grid-cols-2">
                {a.citations.map((c) => <SourceChip key={c.n} c={c} active={active === c.n} onFocus={() => setActive(c.n)} />)}
              </ol>
            </div>
          )}
          {a.restrictedHints.map((h) => <RestrictedHintCard key={h.documentId} hint={h} />)}
          {a.gapId && <p className="banner" data-testid="gap-note"><Glyph name="bell" />{t("gapNote")}</p>}
          {canSave && a.citations.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {saved ? <Pill tone="ok" icon="check" data-testid="saved-pill">{saved}</Pill> : (
                <Btn size="sm" icon="verified" onClick={() => setSaving(true)} disabled={!!a.verifiedAnswerId} title={a.verifiedAnswerId ? t("alreadyVerified") : undefined}>{t("saveAsVerified")}</Btn>
              )}
              <Btn size="sm" kind="ghost" icon="copy" onClick={() => void navigator.clipboard?.writeText(`${a.answer_md}\n\n${a.citations.map((c) => `[${c.n}] ${c.title}${c.url ? ` ${c.url}` : ""}`).join("\n")}`).catch(() => undefined)}>{common("copy")}</Btn>
            </div>
          )}
          <SaveAnswerDialog open={saving} question={turn.question} answer={a} onClose={() => setSaving(false)} onSaved={(label) => { setSaving(false); setSaved(label); }} />
        </div>
      )}
    </article>
  );
}

/** Tiny markdown for answers: paragraphs, "- " lists, **bold**, `code`, and [n] citation buttons. */
function renderAnswer(md: string, active: number | null, onCite: (n: number) => void, t: Translator): ReactNode {
  const inline = (s: string, key: string) => s.split(/(\*\*[^*]+\*\*|`[^`]+`|\[\d+\])/g).map((part, i) => {
    const k = `${key}-${i}`;
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={k}>{part.slice(2, -2)}</strong>;
    if (/^`[^`]+`$/.test(part)) return <code key={k}>{part.slice(1, -1)}</code>;
    const m = /^\[(\d+)\]$/.exec(part);
    if (m) { const n = Number(m[1]); return <button key={k} type="button" className="wk-cite" aria-pressed={active === n} aria-label={t("sourceN", { n })} onClick={() => onCite(n)}>{n}</button>; }
    return <Fragment key={k}>{part}</Fragment>;
  });
  return md.split(/\n{2,}/).map((block, bi) => {
    const lines = block.split("\n");
    if (lines.every((l) => /^\s*-\s+/.test(l))) return <ul key={bi}>{lines.map((l, li) => <li key={li}>{inline(l.replace(/^\s*-\s+/, ""), `${bi}-${li}`)}</li>)}</ul>;
    return <p key={bi}>{inline(block, String(bi))}</p>;
  });
}

function SourceChip({ c, active, onFocus }: { c: Citation; active: boolean; onFocus: () => void }) {
  const t = useT("app.work.ask");
  const p = /notion/.test(c.url ?? "") ? PROVIDER.notion! : /slack/.test(c.url ?? "") ? PROVIDER.slack! : c.url ? PROVIDER.drive! : PROVIDER.upload!;
  return (
    <li className="wk-source" data-active={active} data-testid="source" onMouseEnter={onFocus}>
      <span className="tile"><Glyph name={p.glyph} /></span>
      <div className="min-w-0 flex-1">
        <a href={c.url ?? `/app/work/spaces?doc=${c.documentId}`} target={c.url ? "_blank" : undefined} rel="noreferrer" className="flex items-center gap-1.5 text-sm font-medium hover:underline" onFocus={onFocus}>
          <span className="tabular-nums text-accent">{c.n}</span><span className="truncate">{c.title}</span>{c.url && <Glyph name="external" className="size-3.5 shrink-0 text-faint-text" />}
        </a>
        <p className="mt-0.5 text-xs text-muted">
          {c.updatedAt ? t("metaUpdated", { owner: c.owner ?? t("unknownOwner"), ago: ago(c.updatedAt), space: c.space }) : t("meta", { owner: c.owner ?? t("unknownOwner"), space: c.space })}
          {(c.classification === "confidential" || c.classification === "restricted") && <> · <span className="text-warn">{CLASS_LABEL[c.classification]}</span></>}
        </p>
      </div>
    </li>
  );
}

function RestrictedHintCard({ hint }: { hint: RestrictedHint }) {
  const t = useT("app.work.ask.restricted");
  const common = useT("app.common");
  const { client } = useWork();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  async function send() {
    if (reason.trim().length < 3) { setError(t("reasonShort")); return; }
    setState("busy"); setError(null);
    try { await client.work.requestAccess(hint.documentId, reason.trim()); setState("sent"); } catch (e) { setError(errorMessage(e)); setState("idle"); }
  }
  const ownerName = hint.ownerName ?? t("itsOwner");
  const owner = ownerName.split(" ")[0];
  return (
    <div className="card p-4" data-testid="restricted-hint">
      <div className="flex gap-3">
        <span className="tile"><Glyph name="lock" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{t("relevant", { owner: ownerName })}</p>
          <p className="text-fs-13 text-muted mt-0.5">{t("cantOpen")}</p>
          {state === "sent" ? (
            <p className="mt-3 flex items-center gap-2 text-sm" role="status" data-testid="access-sent"><Glyph name="check" className="size-4 text-success" />{t("sent", { owner: ownerName })}</p>
          ) : !open ? (
            <Btn size="sm" kind="primary" className="mt-3" icon="key" onClick={() => setOpen(true)}>{t("requestAccess")}</Btn>
          ) : (
            <div className="mt-3">
              <Field label={t("why", { owner })} htmlFor={`why-${hint.documentId}`} error={error}>
                <textarea id={`why-${hint.documentId}`} className="textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus aria-invalid={!!error} placeholder={t("reasonPlaceholder")} />
              </Field>
              <div className="mt-3 flex gap-2">
                <Btn size="sm" kind="primary" onClick={send} busy={state === "busy"}>{t("send")}</Btn>
                <Btn size="sm" kind="ghost" onClick={() => setOpen(false)}>{common("cancel")}</Btn>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SaveAnswerDialog({ open, question, answer, onClose, onSaved }: { open: boolean; question: string; answer: AnswerResult; onClose: () => void; onSaved: (label: string) => void }) {
  const t = useT("app.work.ask.save");
  const common = useT("app.common");
  const { client, can, toast, who } = useWork();
  const spaces = useLoad(() => (open ? client.work.spaces() : Promise.resolve([] as Space[])), [open, client]);
  const [q, setQ] = useState(question);
  const [spaceId, setSpaceId] = useState("");
  const [review, setReview] = useState("90");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setQ(question); setError(null); } }, [open, question]);
  const list = (spaces.data ?? []).filter((s) => s.kind !== "personal" && s.role !== null);
  const sel = list.find((s) => s.id === spaceId) ?? list.find((s) => s.name === answer.citations[0]?.space) ?? list[0];
  const canVerify = !!sel && (sel.role === "owner" || sel.role === "editor" || can("org.manage"));
  async function save() {
    if (!q.trim()) { setError(t("questionRequired")); return; }
    setBusy(true); setError(null);
    try {
      if (!sel) throw new Error(t("pickSpace"));
      const a = await client.work.saveAnswer({ question: q.trim(), answer_md: answer.answer_md, citations: answer.citations.map((c) => ({ n: c.n, documentId: c.documentId, chunkId: c.chunkId })), spaceId: sel.id });
      if (canVerify) await client.work.verifyAnswer(a.id, { reviewAt: new Date(Date.now() + Number(review) * 86_400_000).toISOString() });
      toast(canVerify ? t("toastVerified") : t("toastReview"), "success");
      onSaved(canVerify ? t("verifiedIn", { space: sel!.name }) : t("sentToOwner", { owner: who(sel.ownerId, t("spaceOwner")) }));
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={open} onClose={onClose} title={t("title")} description={t("description")}
      footer={<><button type="button" className="btn btn-ghost" onClick={onClose}>{common("cancel")}</button><Btn kind="primary" busy={busy} onClick={save} disabled={!sel}>{canVerify ? t("saveAndVerify") : t("saveForReview")}</Btn></>}>
      <div>
        <Field label={t("question")} htmlFor="va-q"><input id="va-q" className="input" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
        <Field label={t("space")} htmlFor="va-space" help={sel && !canVerify ? t("cantVerify", { space: sel.name, owner: who(sel.ownerId, t("itsOwner")) }) : t("spaceHelp")}>
          <select id="va-space" className="select" value={sel?.id ?? ""} onChange={(e) => setSpaceId(e.target.value)}>
            {list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label={t("reviewIn")} htmlFor="va-review">
          <select id="va-review" className="select" value={review} onChange={(e) => setReview(e.target.value)}>
            <option value="30">{t("months1")}</option><option value="90">{t("months3")}</option><option value="180">{t("months6")}</option><option value="365">{t("year1")}</option>
          </select>
        </Field>
        <div className={cx("card mt-4 p-3 text-sm text-muted")}><p className="line-clamp-3">{answer.answer_md.replace(/\*\*/g, "")}</p><p className="mt-1 text-xs text-faint-text">{t("sourcesAttached", { count: answer.citations.length })}</p></div>
        {error && <p className="field-help text-danger-text" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
