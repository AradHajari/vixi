"use client";
// First-run welcome (docs/qa/2026-10-29/fixes/onboarding-starters.md Step 6): one skippable screen in the chat column
// ("What would you like help with?", nine interest chips), then "Connect your apps" only when a picked interest maps to
// a one-tap app that is configured and not connected. The caller saves the answers (settings.onboarding) and refetches
// the starters. The welcome takes the composer's place, so it shows the wake itself (WakeStatus, QA-007): the wake starts
// at sign-in / app open, never at Skip. Also opened from Settings → Appearance in a Modal.
import { INTERESTS, type Interest, type StarterIcon } from "@hermes/protocol";
import type { Connection, Settings } from "@hermes/client";
// The edu client (charts, graphs, FSRS...) is large and only needed here for the role: loaded on use (sf3-bundle).
const eduApi = async (c: Parameters<typeof import("@hermes/client/edu").eduApi>[0]) => (await import("@hermes/client/edu")).eduApi(c);
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useConnections } from "../../lib/connections";
import { Vixi } from "../brand/mascot";
import { useT } from "../i18n/provider";
import { Modal, Spinner } from "../ui";
import { useApp } from "./app-root";
import { ConnIcon, useConnectFlow } from "./connect-flow";
import { StarterGlyph } from "./chat/empty";
import { UiGlyph } from "./chat/tool-icons";
import { connectRowsFor, roleChange, type WelcomeRole } from "./onboarding-logic";
import { Segmented, SettingRow } from "./page-kit";
import { WakeStatus } from "./wake-status";
import "./chat/chat.css";
import "./pages.css";

const RETRY_KEY = (userId: string) => `vixi:onboarding-retry:${userId}`;

const SEEN_KEY = (userId: string) => `vixi:onboarding-seen:${userId}`;

/** This device finished (or skipped) the welcome for this account: written synchronously, before the save goes out. */
export function onboardingSeenHere(userId: string): boolean {
  try { return localStorage.getItem(SEEN_KEY(userId)) !== null; } catch { return false; }
}
function markOnboardingSeenHere(userId: string): void {
  try { localStorage.setItem(SEEN_KEY(userId), new Date().toISOString()); } catch { /* storage blocked: the server's seenAt decides */ }
}

/** A finish whose save failed (offline, server hiccup): kept on this device and sent again once on the next boot. */
export function onboardingRetry(userId: string): Interest[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(RETRY_KEY(userId)) ?? "null") as unknown;
    return Array.isArray(v) ? (v.filter((x) => (INTERESTS as readonly string[]).includes(x)) as Interest[]) : null;
  } catch { return null; }
}

/**
 * Saves the welcome's answers: optimistic (the welcome is gone at once), then PATCH /v1/settings (the server stamps
 * `seenAt`). A failed save never blocks anyone; it is retried once on the next boot, and the caller learns the outcome
 * (true = saved) to say so. `role` (see roleChange) goes to the learner profile; that is best effort and independent of
 * the settings save.
 */
export function useSaveOnboarding(): (interests: Interest[], role?: WelcomeRole) => Promise<boolean> {
  const { client, settings, setSettings, user } = useApp();
  const current = useRef(settings);
  current.current = settings;
  return useCallback(async (interests: Interest[], role?: WelcomeRole) => {
    const onboarding = { seenAt: new Date().toISOString(), interests };
    markOnboardingSeenHere(user.id);
    setSettings({ ...current.current, onboarding });
    const roleDone = role === undefined ? Promise.resolve() : eduApi(client).then((e) => e.updateProfile({ role })).then(() => undefined, (e: unknown) => console.warn("edu profile", e));
    let ok = true;
    try {
      const saved: Settings = await client.updateSettings({ onboarding });
      setSettings(saved);
      try { localStorage.removeItem(RETRY_KEY(user.id)); } catch { /* storage blocked */ }
    } catch (e) {
      ok = false;
      console.warn("onboarding save failed; retrying on next boot", e);
      try { localStorage.setItem(RETRY_KEY(user.id), JSON.stringify(interests)); } catch { /* storage blocked: shown again next boot */ }
    }
    await roleDone;
    return ok;
  }, [client, setSettings, user.id]);
}

const INTEREST_ICON: Record<Interest, StarterIcon> = {
  email: "inbox", work: "chat", travel: "plane", research: "search", writing: "compose", files: "file", coding: "code", school: "school", home: "home",
};

export function FirstRun({ initial, onFinish, onChange, modal = false }: {
  initial: Interest[];
  /** Continue with no connect step, Done, Later or Skip: the caller saves and moves on. */
  onFinish: (interests: Interest[], role?: WelcomeRole) => void;
  /** Every change of the picks and the pending role change (sending from the composer counts as Skip with these). */
  onChange?: (interests: Interest[], role?: WelcomeRole) => void;
  /** In the Settings modal: no mascot, a smaller title. */
  modal?: boolean;
}) {
  const t = useT("app.onboarding");
  const { client } = useApp();
  const [step, setStep] = useState<"interests" | "connect">("interests");
  const [picked, setPicked] = useState<Interest[]>(initial);
  const [role, setRole] = useState<WelcomeRole>(null);
  /** The role already on the profile (set at sign-up or by an earlier welcome); null until read. */
  const [saved, setSaved] = useState<WelcomeRole>(null);
  const [rows, setRows] = useState<string[]>([]);
  const { list } = useConnections();
  const flow = useConnectFlow({ inlineOAuth: true });
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);

  const change = (interests: readonly string[] = picked) => roleChange({ interests, role, saved });
  useEffect(() => { onChange?.(picked, change()); }, [picked, role, saved]); // eslint-disable-line react-hooks/exhaustive-deps
  // A role chosen at sign-up (/signup?for=teacher) preselects School and the role. Fail-soft.
  useEffect(() => {
    let live = true;
    eduApi(client).then((e) => e.profile()).then((p) => {
      if (!live || (p.role !== "student" && p.role !== "teacher")) return;
      setRole(p.role);
      setSaved(p.role);
      setPicked((cur) => (cur.includes("school") ? cur : [...cur, "school"]));
    }, () => undefined);
    return () => { live = false; };
  }, [client]);
  // Focus follows the step (not on first paint: the composer keeps it).
  useEffect(() => { if (first.current) { first.current = false; return; } title.current?.focus(); }, [step]);

  const toggle = (i: Interest) => setPicked((cur) => (cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i]));
  // Choosing a role only changes this screen; it is written when the welcome finishes (roleChange).
  const pickRole = (r: "student" | "teacher") => setRole((cur) => (cur === r ? null : r)); // tapping the chosen one again unsets it
  const ordered = () => INTERESTS.filter((i) => picked.includes(i));
  const next = () => {
    const ids = connectRowsFor(ordered(), list).map((c) => c.id);
    if (ids.length) { setRows(ids); setStep("connect"); } else finish();
  };
  const finish = () => onFinish(ordered(), change());

  // The buttons sit right under the choices; on the first-run screen the wake status shows just above them (in the
  // Settings sheet Vixi is already up).
  const foot = (buttons: ReactNode) => (
    <>
      {!modal && <WakeStatus />}
      <div className="ct-onb-foot">{buttons}</div>
    </>
  );

  const heading = (text: string, sub: string) => (
    <>
      {!modal && step === "interests" && <Vixi state="wave" size={80} priority />}
      <h2 ref={title} id={titleId} tabIndex={-1} className={modal ? "sr-only" : "ct-hero-title"}>{text}</h2>
      {sub && <p className="ct-onb-sub">{sub}</p>}
    </>
  );

  return (
    <div role="group" aria-labelledby={titleId} key={step} className="ct-onb vx-fade" data-modal={modal || undefined} data-testid="first-run" data-step={step}>
      {step === "interests" ? (
        <>
          {heading(t("title"), t("subtitle"))}
          <div className="ct-interests" data-testid="interests">
            {INTERESTS.map((i) => {
              const on = picked.includes(i);
              return (
                <button key={i} type="button" role="checkbox" aria-checked={on} onClick={() => toggle(i)} data-interest={i} className="ct-interest">
                  <span className="ct-interest-icon" aria-hidden>
                    <StarterGlyph icon={INTEREST_ICON[i]} className="size-[18px]" />
                    <UiGlyph name="check" className="size-[18px]" strokeWidth={2.2} />
                  </span>
                  <span className="min-w-0 line-clamp-2 py-1.5 leading-[1.2]">{t(`interests.${i}`)}</span>
                </button>
              );
            })}
          </div>
          <div className="vx-collapse w-full" data-open={picked.includes("school")}>
            <div inert={!picked.includes("school") || undefined}>
              <div className="mx-auto w-full max-w-[320px] pt-3" data-testid={picked.includes("school") ? "school-role" : undefined}>
                <Segmented<"student" | "teacher" | "">
                  label={t("interests.school")} value={role === "student" || role === "teacher" ? role : ""} onChange={(v) => { if (v) pickRole(v); }}
                  options={[{ value: "student", label: t("student") }, { value: "teacher", label: t("teacher") }]}
                />
              </div>
            </div>
          </div>
          {foot(<>
            <button type="button" className="btn btn-primary btn-lg" onClick={next} data-testid="first-run-continue">{t("continue")}</button>
            <button type="button" className="btn btn-ghost" onClick={finish} data-testid="first-run-skip">{t("skip")}</button>
          </>)}
        </>
      ) : (
        <>
          {heading(t("connectTitle"), t("connectSubtitle"))}
          <ul className="group mt-6 w-full text-start" data-testid="first-run-apps">
            {rows.map((id) => {
              const c = list?.find((x) => x.id === id);
              return c ? <AppRow key={id} c={c} flow={flow} /> : null;
            })}
          </ul>
          {foot(<>
            <button type="button" className="btn btn-primary btn-lg" onClick={finish} data-testid="first-run-done">{t("done")}</button>
            <button type="button" className="btn btn-ghost" onClick={finish} data-testid="first-run-later">{t("later")}</button>
          </>)}
          {flow.dialogs}
        </>
      )}
    </div>
  );
}

function AppRow({ c, flow }: { c: Connection; flow: ReturnType<typeof useConnectFlow> }) {
  const t = useT("app.onboarding");
  const te = useT("app.chat.empty");
  const connected = c.state === "connected" && !c.needsReconnect;
  const oauth = flow.oauth?.id === c.id ? flow.oauth : null;
  const blocked = !!oauth && (oauth.blocked || oauth.abandoned);
  const connecting = !connected && !blocked && (flow.busy === c.id || !!oauth);
  return (
    <li className="group-row" data-testid={`first-run-app-${c.id}`}>
      <ConnIcon c={c} size={32} />
      <span className="min-w-0 flex-1">
        <span className="group-title block">{c.name}</span>
        <span className="group-detail block truncate">{c.unlocks.join(" · ")}</span>
      </span>
      {connected ? (
        <span className="badge badge-success vx-pop" role="status">
          <UiGlyph name="check" className="size-3.5" />{c.account ? t("connectedAs", { account: c.account }) : te("connected")}
        </span>
      ) : blocked ? (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => oauth!.retry()}>{te("openSignIn")}</button>
      ) : (
        <button type="button" className="btn btn-secondary btn-sm" disabled={connecting} aria-busy={connecting || undefined} onClick={() => void flow.connect(c)}>
          {connecting ? <><Spinner className="size-3.5" />{te("connecting")}</> : t("connect")}
        </button>
      )}
    </li>
  );
}

/** Settings → Appearance: change the interests later (the same welcome, in a sheet, with the saved picks). */
export function PersonaliseSetting() {
  const t = useT("app.onboarding");
  const { settings, toast } = useApp();
  const save = useSaveOnboarding();
  const tc = useT("app.common");
  const [open, setOpen] = useState(false);
  const saved = (settings as Partial<Settings>).onboarding;
  if (!saved) return null; // an older server cannot store the answers
  return (
    <>
      <SettingRow title={t("reopen")} description={t("reopenHint")}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(true)} data-testid="personalise-open">{t("reopen")}</button>
      </SettingRow>
      <Modal open={open} onClose={() => setOpen(false)} title={t("reopen")} size="lg">
        {open && (
          <FirstRun modal initial={saved.interests} onFinish={(i, r) => { setOpen(false); void save(i, r).then((ok) => toast(ok ? tc("saved") : t("saveFailed"), ok ? undefined : "error")); }} />
        )}
      </Modal>
    </>
  );
}
