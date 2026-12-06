"use client";
// "Send Vixi to a meeting" (Work home, teammate detail): a bot named "<teammate> · Vixi notes (AI)" joins a Zoom,
// Meet, Teams or Webex call, announces itself in the meeting chat, and files notes, decisions and action items into a
// Space; the follow-up email waits for the organizer's approval. Plus the recent meetings list and their notes.
import { useState } from "react";
import type { MeetingBotDto } from "@hermes/client";
import { Glyph } from "./glyphs";
import { Btn, Drawer, EmptyState, Field, LoadingRows, Pill, ago, useAction, useLoad } from "./kit";
import { useWork } from "./org";
import { useT } from "../i18n/provider";

const DISCLOSURE = "Vixi notes (AI)";
// Labels live in app.work.meetings.status.<key>.
const STATUS: Record<MeetingBotDto["status"], { tone?: "ok" | "warn" | "bad" | "accent" }> = {
  scheduled: {}, joining: { tone: "accent" }, in_call: { tone: "accent" },
  processing: { tone: "accent" }, ready: { tone: "ok" }, failed: { tone: "bad" }, cancelled: {},
};
const PLATFORM: Record<string, string> = { zoom: "Zoom", google_meet: "Google Meet", teams: "Microsoft Teams", webex: "Webex" };
const LINK = /^https:\/\/([a-z0-9-]+\.)*(zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com)\//i;

export function SendToMeeting({ agentId, agentName, onSent, kind = "secondary" }: { agentId?: string; agentName?: string; onSent?: () => void; kind?: "primary" | "secondary" | "ghost" }) {
  const t = useT("app.work.meetings");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Btn kind={kind} icon="calendar" onClick={() => setOpen(true)} data-testid="send-to-meeting">{agentName ? t("sendNamed", { name: agentName }) : t("sendVixi")}</Btn>
      <SendDrawer open={open} onClose={() => setOpen(false)} agentId={agentId} onSent={() => { setOpen(false); onSent?.(); }} />
    </>
  );
}

function SendDrawer({ open, onClose, agentId, onSent }: { open: boolean; onClose: () => void; agentId?: string; onSent: () => void }) {
  const t = useT("app.work.meetings");
  const common = useT("app.common");
  const { client, toast } = useWork();
  const opts = useLoad(async () => {
    if (!open) return null;
    const [spaces, agents, settings] = await Promise.all([client.work.spaces(), client.work.agents().catch(() => []), client.work.meetingSettings().catch(() => null)]);
    return { spaces: spaces.filter((s) => s.role === "owner" || s.role === "editor"), agents: agents.filter((a) => a.stage !== "retired"), settings };
  }, [client, open]);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [spaceId, setSpaceId] = useState("");
  const [teammate, setTeammate] = useState<string | null>(null);
  const [attendees, setAttendees] = useState("");
  const [autoJoin, setAutoJoin] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useAction();
  const d = opts.data;
  const chosenAgent = teammate ?? agentId ?? d?.settings?.agentId ?? "";
  const chosenSpace = spaceId || d?.settings?.spaceId || d?.spaces[0]?.id || "";
  const agentName = d?.agents.find((a) => a.id === chosenAgent)?.name;
  const botName = `${agentName ? `${agentName} · ` : ""}${DISCLOSURE}`;
  const auto = autoJoin ?? d?.settings?.autoJoin ?? false;

  const submit = () => run("send", async () => {
    setError(null);
    if (!LINK.test(url.trim())) { setError(t("linkError")); return; }
    const emails = attendees.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    await client.work.sendMeetingBot({ meetingUrl: url.trim(), title: title.trim() || undefined, spaceId: chosenSpace || null, agentId: chosenAgent || null, attendees: emails });
    if (d?.settings && autoJoin !== null && autoJoin !== d.settings.autoJoin) {
      await client.work.saveMeetingSettings({ autoJoin, spaceId: chosenSpace || null, agentId: chosenAgent || null, tracker: d.settings.tracker });
    }
    toast(t("onTheWay", { bot: botName }), "success");
    setUrl(""); setTitle(""); setAttendees(""); setAutoJoin(null);
    onSent();
  }, (m) => setError(m));

  return (
    <Drawer open={open} onClose={onClose} title={t("sendVixi")} sub={t("drawerSub")} testid="meeting-drawer"
      footer={<><Btn kind="ghost" onClick={onClose}>{common("cancel")}</Btn><Btn kind="primary" icon="send" busy={busy === "send"} onClick={submit} disabled={!d}>{t("sendButton")}</Btn></>}>
      {!d ? <LoadingRows n={4} /> : d.settings && !d.settings.configured ? (
        <EmptyState icon="calendar" title={t("notSetUpTitle")}>{t("notSetUpBody")}</EmptyState>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <Field label={t("linkLabel")} htmlFor="mt-url" error={error}>
            <input id="mt-url" className="input" value={url} onChange={(e) => { setUrl(e.target.value); setError(null); }} placeholder="https://acme.zoom.us/j/…" inputMode="url" autoCapitalize="off" spellCheck={false} autoFocus />
          </Field>
          <Field label={t("titleLabel")} htmlFor="mt-title"><input id="mt-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("titlePlaceholder")} /></Field>
          <Field label={t("fileIn")} htmlFor="mt-space" help={t("fileInHelp")}>
            <select id="mt-space" className="select" value={chosenSpace} onChange={(e) => setSpaceId(e.target.value)}>
              {d.spaces.map((s) => <option key={s.id} value={s.id}>{s.kind === "personal" ? t("mySpace") : s.name}</option>)}
            </select>
          </Field>
          {!agentId && (
            <Field label={t("teammateLabel")} htmlFor="mt-agent" help={t("teammateHelp")}>
              <select id="mt-agent" className="select" value={chosenAgent} onChange={(e) => setTeammate(e.target.value)}>
                <option value="">{t("vixiOnly")}</option>
                {d.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
          )}
          <Field label={t("attendeesLabel")} htmlFor="mt-people" help={t("attendeesHelp")}>
            <textarea id="mt-people" className="textarea" rows={2} value={attendees} onChange={(e) => setAttendees(e.target.value)} placeholder="dana@acme.com, kai@northwind.io" />
          </Field>
          {d.settings && (
            <label className="flex items-start gap-2.5 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--fill)]" checked={auto} onChange={(e) => setAutoJoin(e.target.checked)} data-testid="meeting-autojoin" />
              <span>{t("autoJoin")}<span className="text-fs-13 text-muted block">{t("orgRule", { rule: t(`rule.${d.settings.orgRule}`) })}</span></span>
            </label>
          )}
          <p className="banner" data-testid="meeting-disclosure"><Glyph name="info" /><span>{t.rich("disclosure", { bot: botName, b: (c) => <b>{c}</b> })}</span></p>
        </form>
      )}
    </Drawer>
  );
}

/** Recent meetings (Work home) with a notes drawer. */
export function MeetingsList({ version = 0 }: { version?: number }) {
  const t = useT("app.work.meetings");
  const { client } = useWork();
  const list = useLoad(() => client.work.meetingBots(), [client, version]);
  const [openId, setOpenId] = useState<string | null>(null);
  if (list.data === null) return <LoadingRows n={2} />;
  if (!list.data.length) return <EmptyState icon="calendar" title={t("emptyTitle")}>{t("emptyBody")}</EmptyState>;
  return (
    <>
      <ul className="group" data-testid="meetings-list">
        {list.data.slice(0, 5).map((m) => (
          <li key={m.id}>
            <button type="button" className="flex w-full items-center gap-3 px-4 py-3.5 text-start transition hover:bg-[var(--hover)] sm:px-5" onClick={() => setOpenId(m.id)}>
              <span className="tile"><Glyph name="calendar" /></span>
              <span className="min-w-0 flex-1">
                <span className="group-title block">{m.title ?? t("callTitle", { platform: PLATFORM[m.platform] ?? t("meetingWord") })}</span>
                <span className="group-detail block">{m.botName} · {PLATFORM[m.platform] ?? m.platform} · {ago(m.joinAt ?? m.createdAt)}</span>
              </span>
              <Pill tone={STATUS[m.status].tone}>{t(`status.${m.status}`)}</Pill>
            </button>
          </li>
        ))}
      </ul>
      <NotesDrawer id={openId} onClose={() => setOpenId(null)} />
    </>
  );
}

function NotesDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const t = useT("app.work.meetings");
  const { client } = useWork();
  const m = useLoad(() => (id ? client.work.meetingNotes(id) : Promise.resolve(null)), [client, id]);
  const d = m.data;
  const n = d?.notes;
  return (
    <Drawer open={!!id} onClose={onClose} title={d?.title ?? t("notesTitle")} sub={d ? t("notesSub", { bot: d.botName, status: t(`status.${d.status}`) }) : undefined} testid="meeting-notes">
      {!d ? <LoadingRows n={4} /> : !n ? (
        <EmptyState icon="clock" title={d.status === "failed" ? t("noNotes") : t("notReady")}>{d.status === "failed" ? d.error ?? t("botFailed") : t("notReadyBody")}</EmptyState>
      ) : (
        <div className="flex flex-col gap-5 text-fs-14 leading-relaxed">
          <section><h3 className="mb-1.5 text-fs-13 font-semibold uppercase tracking-wide text-muted">{t("summary")}</h3><p>{n.summary}</p></section>
          {n.decisions.length > 0 && <section><h3 className="mb-1.5 text-fs-13 font-semibold uppercase tracking-wide text-muted">{t("decisions")}</h3><ul className="list-disc space-y-1 ps-5">{n.decisions.map((x) => <li key={x}>{x}</li>)}</ul></section>}
          <section>
            <h3 className="mb-1.5 text-fs-13 font-semibold uppercase tracking-wide text-muted">{t("actionItems")}</h3>
            {n.actionItems.length ? (
              <ul className="space-y-2">{n.actionItems.map((a) => (
                <li key={a.text} className="flex items-start gap-2">
                  <Glyph name={a.filed.kind === "none" ? "minus" : "check"} className="mt-1 size-4 shrink-0 text-faint-text" />
                  <span className="min-w-0 flex-1">{a.text}{a.owner ? <span className="text-fs-13 text-muted"> · {a.due ? t("ownerDue", { owner: a.owner, due: a.due }) : a.owner}</span> : null}</span>
                  <Pill>{a.filed.kind === "tracker" ? a.filed.ref ?? t("tracker") : a.filed.kind === "task" ? t("teammateTask") : t("notFiled")}</Pill>
                </li>
              ))}</ul>
            ) : <p className="text-fs-13 text-muted">{t("none")}</p>}
          </section>
          {n.followUp && n.followUp.status !== "skipped" && (
            <p className="banner"><Glyph name="mail" /><span>{t("followUp", { subject: n.followUp.subject ?? "", count: n.followUp.to.length, status: t(`followStatus.${n.followUp.status}`) })}</span></p>
          )}
          {n.crm && <p className="banner"><Glyph name="chart" /><span>{t(n.crm.kind === "proposal" ? "crmProposals" : "crmApprovals")}</span></p>}
        </div>
      )}
    </Drawer>
  );
}
