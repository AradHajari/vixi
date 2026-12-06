"use client";
import { COMPACTION_LIMIT_PRESETS, DEFAULT_COMPACTION_LIMIT } from "@hermes/protocol";
import { SETTINGS_SECTIONS, settingsHashTarget, settingsSectionOf, type SettingsSection } from "./settings-hash";
import { askConfirm } from "../../lib/confirm";
import Link, { useSearchParams } from "../../platform/router";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Settings } from "@hermes/client";
import { CONNECTIONS, DEFAULT_ROUTE_ORDER, formatPlanPrice, planDef, type ReviewMode, type RouteKind } from "@hermes/protocol";
import { approvalFloors, billingSummary, planLevel, reviewModes, routeNames } from "../../lib/proto-text";
import { brandCopy, keepAwakeUntil, money, relativeTime, serviceName, type KeepAwake } from "../../lib/format";
import { errorMessage } from "../../lib/hermes";
import { deleteOutcome, emailMatches } from "../../lib/account-delete";
import { getHost } from "../../platform/host";
import { NotifyError, useDeviceNotifications } from "../../lib/device-notify";
import { DEFAULT_QUIET, deviceMuted, previewsHidden, useNotifyPrefs, type NotifyPrivacyPatch } from "../../lib/notify-prefs";
import { useLocale, useT } from "../i18n/provider";
import { LanguagePicker } from "./language-picker";
import { AutoModeCard } from "./auto-mode";
import { ServerSettings, useOwnerSettings } from "./server-settings";
import { PersonaliseSetting } from "./onboarding";
import { ErrorBox, Modal, Skeleton, Spinner, Toggle, applyTheme, currentTheme, cx, type Theme } from "../ui";
import { useApp } from "./app-root";
import { UpgradePrompt, useHasFeature } from "./billing";
import { formatDay } from "./billing-banner";
import { Icon } from "./icons";
import { BackLink, EmptyCard, PageFrame, PageHead, Row, Rows, Section, Seg } from "./pages-ui";
import { SearchField } from "./knowledge-tree";
import { WorkSettingsCard } from "../work-app/settings-card";
import { setOrg, useOrgState } from "../work-app/org";
import { isSchoolAdmin } from "../learn/school/logic";
import { DataExportRow, SignInMethodRows } from "./account-security";
import { AppUpdatesCard } from "./app-updates";
import { LocalRunnerCard } from "./local-runner";
const AgentsSettings = lazy(async () => ({ default: (await import("./agents/agents-settings")).AgentsSettings }));
import { ThisComputerCard } from "./this-computer";
import { FullAccessCard } from "./full-access";
// Lazy: the calendar store only loads when that section opens.
const CalendarSettingsSection = lazy(async () => ({ default: (await import("../calendar/settings-section")).CalendarSettingsSection }));
// Lazy: Settings → Usage (charts, detail table) loads when that section opens.
const UsageSection = lazy(async () => ({ default: (await import("./usage/usage-section")).UsageSection }));

/** Deleting this saved credential disconnects its card (saved logins and custom APIs keep one item per entry instead). */
const disconnectsCard = (service: string) => service !== "site_logins" && service !== "custom_api" && CONNECTIONS.some((c) => c.id === service);

type VaultItem = Awaited<ReturnType<ReturnType<typeof useApp>["client"]["vault"]>>[number];

/** Settings → School: only for owners / admins of an existing school organization (schools are set up by sales). */
function SchoolSettingsCard() {
  const t = useT("app.settings.school");
  const s = useOrgState();
  if (!isSchoolAdmin(s.cur)) return null;
  return (
    <Section id="school" title={t("title")} description={t("description")}>
      <Rows>
        <Row icon="learn" title={t("console")} detail={t.rich("manage", { org: s.cur!.org.name, b: (c) => <span className="font-medium text-text">{c}</span> })}>
          <Link href="/app/settings/school" className="btn btn-secondary btn-sm" data-testid="settings-school-link">{t("open")}</Link>
        </Row>
      </Rows>
    </Section>
  );
}

const MODE_ICON: Record<string, string> = { manual: "shield", smart: "sparkle", auto: "bolt" };

/** Settings → Notifications: "done" / "needs your input" for chats, on this device only (web push, native push or local). */
function DeviceNotificationsCard() {
  const t = useT("app.settings.notifications");
  const { client, toast } = useApp();
  const host = getHost();
  const { mode, setup, on, busy, set } = useDeviceNotifications(host, client);
  const [pre, setPre] = useState(false);
  // Inside an app the OS owns the switch ("browser or system settings" is for a tab).
  const notifyErrorText = (code: NotifyError["code"]) => (code === "denied" ? (host.kind === "web" ? t("denied") : t("deniedApp")) : code === "failed" ? t("failed") : t("unavailable"));
  async function change(v: boolean) {
    try {
      await set(v);
      toast(v ? t("turnedOn") : t("turnedOff"), v ? "success" : "info");
    } catch (e) {
      toast(e instanceof NotifyError ? notifyErrorText(e.code) : errorMessage(e), "error");
    }
  }
  return (
    <Section id="notifications" title={t("title")}>
      <Rows>
        {setup === "homeScreen" ? (
          // iPhone/iPad browser tab: iOS gives web push only to the web app on the Home Screen, so say how to get there.
          <div className="group-row pg-row-block" data-testid="notify-setup-home-screen">
            <p className="group-title">{t("thisDevice")}</p>
            <p className="group-detail">{t("setup.homeScreen")}</p>
            <ol className="group-detail mt-2 list-decimal space-y-1 ps-5">
              <li>{t("setup.step1")}</li>
              <li>{t("setup.step2")}</li>
              <li>{t("setup.step3")}</li>
            </ol>
          </div>
        ) : !mode ? (
          <Row icon="bell" title={t("thisDevice")} detail={setup === "updateIos" ? t("setup.updateIos") : t("unavailable")} />
        ) : (
          <Row icon="bell" title={t("thisDevice")} htmlFor="notify-device" info={mode === "local" ? t("thisDeviceHintLocal") : t("thisDeviceHint")}>
            {on === null ? <Spinner /> : <Toggle id="notify-device" label={t("thisDevice")} checked={on} disabled={busy} onChange={(v) => { if (v) setPre(true); else void change(false); }} />}
          </Row>
        )}
      </Rows>
      <ChatNotificationRows />
      <NotifyPrivacyRows deviceId={client.deviceId ?? null} />
      {/* Explain first; the system's own permission prompt only appears after "Continue" (and can't be shown again once refused). */}
      <Modal
        open={pre} size="sm" onClose={() => setPre(false)} title={t("pre.title")} description={t("pre.body")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setPre(false)} data-testid="notify-not-now">{t("pre.notNow")}</button>
          <button type="button" className="btn btn-primary" onClick={() => { setPre(false); void change(true); }} data-testid="notify-continue">{t("pre.continue")}</button>
        </>}
      />
    </Section>
  );
}

/** Which chat events notify, on every device (server-side, docs/NOTIFICATIONS.md). Workspaces, projects and single chats
 *  override the main switch from their own menus; the most specific one wins. */
function ChatNotificationRows() {
  const t = useT("app.settings.notifications.chats");
  const { client, toast } = useApp();
  const { prefs, store } = useNotifyPrefs(client);
  const save = (patch: Parameters<typeof store.set>[0]) => void store.set(patch).catch(() => toast(t("saveFailed"), "error"));
  const overrides = prefs ? Object.keys(prefs.chats).length + Object.keys(prefs.projects).length + Object.keys(prefs.workspaces).length : 0;
  const EVENTS = [["done", "check-circle"], ["question", "info"], ["approval", "shield"]] as const;
  return (
    <Rows className="mt-3" data-testid="notify-chats">
      <Row icon="chat" title={t("all")} htmlFor="notify-all" detail={overrides ? t("allHintOverrides") : undefined} info={overrides ? undefined : t("allHint")}>
        {!prefs ? <Spinner /> : <Toggle id="notify-all" label={t("all")} checked={prefs.on} onChange={(v) => save({ scope: "global", on: v })} />}
      </Row>
      {EVENTS.map(([ev, icon]) => (
        <Row key={ev} icon={icon} title={t(ev)} htmlFor={`notify-ev-${ev}`} detail={t(`${ev}Hint`)} className={cx("vx-fade", prefs && !prefs.on && !overrides && "opacity-60")}>
          {!prefs ? <Spinner /> : <Toggle id={`notify-ev-${ev}`} label={t(ev)} checked={prefs.events[ev]} onChange={(v) => save({ scope: "global", events: { [ev]: v } })} />}
        </Row>
      ))}
    </Rows>
  );
}

/** Privacy and control (synced, docs/NOTIFICATIONS.md): message text on the lock screen, mute this device, quiet hours. */
export function NotifyPrivacyRows({ deviceId }: { deviceId: string | null }) {
  const t = useT("app.settings.notifications.privacy");
  const { client, toast } = useApp();
  const { prefs, store } = useNotifyPrefs(client);
  const save = (patch: NotifyPrivacyPatch) => void store.setPrivacy(patch).catch(() => toast(t("saveFailed"), "error"));
  const quiet = prefs?.quiet ?? null;
  const q = quiet ?? DEFAULT_QUIET;
  const setTime = (k: "start" | "end", v: string) => { if (/^\d{2}:\d{2}$/.test(v)) save({ scope: "global", quiet: { ...q, on: true, [k]: v } }); };
  return (
    <Rows className="mt-3" data-testid="notify-privacy">
      <Row icon="lock" title={t("previews")} htmlFor="notify-previews" detail={t("previewsHint")}>
        {!prefs ? <Spinner /> : <Toggle id="notify-previews" label={t("previews")} checked={previewsHidden(prefs)} onChange={(v) => save({ scope: "global", previews: v ? "hide" : "show" })} />}
      </Row>
      {deviceId && (
        <Row icon="bell" title={t("mute")} htmlFor="notify-mute" detail={t("muteHint")}>
          {!prefs ? <Spinner /> : <Toggle id="notify-mute" label={t("mute")} checked={deviceMuted(prefs, deviceId)} onChange={(v) => save({ scope: "device", id: deviceId, muted: v })} />}
        </Row>
      )}
      <Row icon="moon" title={t("quiet")} htmlFor="notify-quiet" detail={t("quietHint")}>
        {!prefs ? <Spinner /> : <Toggle id="notify-quiet" label={t("quiet")} checked={!!quiet?.on} onChange={(v) => save({ scope: "global", quiet: { ...q, on: v } })} />}
      </Row>
      {quiet?.on && (
        <div className="group-row pg-row-block vx-fade" data-testid="notify-quiet-hours">
          <div className="flex flex-wrap items-center gap-3">
            <label className="group-detail flex items-center gap-2" htmlFor="notify-quiet-start">{t("from")}
              <input id="notify-quiet-start" type="time" className="input" value={q.start} onChange={(e) => setTime("start", e.target.value)} />
            </label>
            <label className="group-detail flex items-center gap-2" htmlFor="notify-quiet-end">{t("to")}
              <input id="notify-quiet-end" type="time" className="input" value={q.end} onChange={(e) => setTime("end", e.target.value)} />
            </label>
          </div>
        </div>
      )}
    </Rows>
  );
}

export function SettingsView() {
  const t = useT("app.settings");
  const ux = useT("app.pagesUx");
  const tk = useT("app.knows");
  const tp = useT("app.paymentsPage");
  const tu = useT("app.usage");
  const ts = useT("app.selfHosted.server");
  const common = useT("app.common");
  const locale = useLocale();
  const { client, user, instance, settings, setSettings, engine, refreshEngine, toast, signOut, billing, bumpConnections, openReport, openPassword } = useApp();
  const canKeepAwake = useHasFeature("keepAwake") !== false;
  const canBestOfTwo = useHasFeature("bestOfTwo") !== false;
  const owner = useOwnerSettings(client);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>("system");
  const [caps, setCaps] = useState({ per: String(settings.spendCapPerTxn), month: String(settings.spendCapMonthly), currency: settings.currency });
  // The limits can change outside this form (a "Raise limit and approve" from the approval sheet): follow them, or Save would undo the raise.
  useEffect(() => {
    setCaps({ per: String(settings.spendCapPerTxn), month: String(settings.spendCapMonthly), currency: settings.currency });
  }, [settings.spendCapPerTxn, settings.spendCapMonthly, settings.currency]);
  const [vault, setVault] = useState<VaultItem[] | null>(null);
  const [vaultErr, setVaultErr] = useState<string | null>(null);
  const [removing, setRemoving] = useState<VaultItem | null>(null);
  const [confirmOut, setConfirmOut] = useState(false);
  const [floorsOpen, setFloorsOpen] = useState(false);
  const [find, setFind] = useState("");
  const [capsTouched, setCapsTouched] = useState(false);
  // Opened from Payments ("Change limits"): the way back there stays on top.
  const fromPayments = useSearchParams().get("from") === "payments";
  const [deleting, setDeleting] = useState(false);
  const [typedEmail, setTypedEmail] = useState("");
  const [deleteProof, setDeleteProof] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState<{ unsupported: boolean; message: string } | null>(null);
  // A work org's approval ceiling (its policies for this person): personal modes looser than it are off.
  const org = useOrgState();
  const ceiling = org.cur?.approvalCeiling ?? null;
  const ORDER = ["manual", "smart", "auto"];
  const looser = (m: string) => !!ceiling && ORDER.indexOf(m) > ORDER.indexOf(ceiling);

  useEffect(() => setTheme(currentTheme()), []);
  useEffect(() => { void refreshEngine(); }, [refreshEngine]);
  // The open section follows the URL hash (`#account`, or an older anchor inside one such as `#data`). Phones show the list of
  // sections until one is opened (null); from 900 px up the first section is always open.
  const [section, setSection] = useState<SettingsSection | null>(null);
  useEffect(() => {
    const sync = () => setSection(settingsSectionOf(window.location.hash));
    sync();
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => { window.removeEventListener("popstate", sync); window.removeEventListener("hashchange", sync); };
  }, []);
  function openSection(id: SettingsSection) {
    if (window.location.hash !== `#${id}`) window.history.pushState(null, "", `${window.location.pathname}${window.location.search}#${id}`);
    setSection(id);
    document.querySelector(".pg-scroll")?.scrollTo({ top: 0 });
  }
  function closeSection() {
    window.history.pushState(null, "", `${window.location.pathname}${window.location.search}`);
    setSection(null);
  }
  // Emailed links (/app/settings#data, #password): the page only mounts after /v1/me resolves, so the browser's own
  // hash scroll has nothing to find. Scroll once the rows exist (they may render a frame later), and open the sheet for #password.
  useEffect(() => {
    const id = window.location.hash.replace(/^#/, "");
    const target = settingsHashTarget(window.location.hash);
    if (!id || (SETTINGS_SECTIONS as readonly string[]).includes(id)) return; // a bare section opens at its top
    if (target === "password") openPassword();
    let tries = 0, raf = 0;
    const go = () => {
      const el = document.getElementById(id);
      if (el) el.scrollIntoView({ block: "center" });
      else if (tries++ < 30) raf = requestAnimationFrame(go);
    };
    go();
    return () => cancelAnimationFrame(raf);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const loadVault = useCallback(async () => {
    try { setVault(await client.vault()); setVaultErr(null); } catch (e) { setVaultErr(errorMessage(e)); }
  }, [client]);
  useEffect(() => { void loadVault(); }, [loadVault]);

  /** Saves `p` (shown at once, rolled back on failure). Resolves true when saved. */
  async function patch(key: string, p: Partial<Settings>, msg?: string): Promise<boolean> {
    setSaving(key); setError(null);
    const prev = settings;
    setSettings({ ...settings, ...p });
    try {
      setSettings(await client.updateSettings(p));
      if (msg) toast(msg, "success");
      if ("codingDefaultEngine" in p) await refreshEngine();
      return true;
    } catch (e) { setSettings(prev); setError(errorMessage(e)); return false; } finally { setSaving(null); }
  }

  /** The default approval mode: saved, then the running Vixi computer told to re-read it now (QA-003). A failed refresh is
   *  shown, not swallowed (the instance still picks the setting up on its next sync). */
  async function setReviewMode(mode: ReviewMode, label: string) {
    if (!(await patch("review", { reviewMode: mode }, t("approvals.set", { mode: label })))) return;
    if (instance.status !== "running") return; // it reads Settings when it starts
    try { await client.refreshInstanceSettings(); } catch (e) { toast(errorMessage(e), "error"); }
  }
  async function setCompactionLimit(tokens: number) {
    const label = `${Math.round(tokens / 1000)}k`;
    if (!(await patch("compactionLimit", { compactionLimit: tokens }, t("compaction.saved", { at: label })))) return;
    if (instance.status !== "running") return;
    try { await client.refreshInstanceSettings(); } catch (e) { toast(errorMessage(e), "error"); }
  }

  // What is wrong with the typed limits, and in which field: said at the form as soon as a field is left, not after Save.
  const capNum = (v: string) => (v.trim() === "" ? NaN : Number(v));
  const capsBad: "per" | "month" | null = !(capNum(caps.per) >= 0) ? "per" : !(capNum(caps.month) >= 0) ? "month" : capNum(caps.per) > capNum(caps.month) ? "per" : null;
  const capsProblem = !capsBad ? null : capNum(caps.per) > capNum(caps.month) ? t("spend.errorOrder") : t("spend.errorNegative");
  async function saveCaps(e: FormEvent) {
    e.preventDefault();
    if (capsBad) { setCapsTouched(true); document.getElementById(capsBad === "per" ? "cap-per" : "cap-month")?.focus(); return; }
    if (await patch("caps", { spendCapPerTxn: Number(caps.per), spendCapMonthly: Number(caps.month), currency: caps.currency }, t("spend.saved"))) setCapsTouched(false);
  }

  async function deleteAccount() {
    setDeleteBusy(true); setDeleteErr(null);
    try { await client.deleteAccount(typedEmail, /^\d{6}$/.test(deleteProof.trim()) && codeSent ? { code: deleteProof.trim() } : { password: deleteProof }); window.location.assign("/signin?deleted=1"); }
    catch (e) { const o = deleteOutcome(e); setDeleteErr({ unsupported: o.kind === "unsupported", message: o.message }); }
    finally { setDeleteBusy(false); }
  }

  const capsDirty = caps.per !== String(settings.spendCapPerTxn) || caps.month !== String(settings.spendCapMonthly) || caps.currency !== settings.currency;
  const keepAwakeActive = settings.keepAwakeUntil && Date.parse(settings.keepAwakeUntil) > Date.now();
  const connected = engine?.connected ?? { claude_code: false, codex: false };
  const engineName = (e: string | null | undefined) => (e === "codex" ? "Codex" : e === "claude_code" ? "Claude Code" : "Vixi");
  const initial = (user.name || user.email).slice(0, 1);

  const SECTION_ICON: Record<SettingsSection, string> = { appearance: "sun", account: "user", approvals: "shield", spending: "card", usage: "receipt", notifications: "bell", calendar: "calendar", privacy: "lock", agents: "code", connections: "plug", server: "globe", danger: "alert" };
  const SECTION_LABEL: Record<SettingsSection, string> = {
    appearance: t("appearance.title"), account: t("nav.account"), approvals: t("nav.approvals"), spending: t("spend.title"), usage: tu("title"), notifications: t("notifications.title"), calendar: t("nav.calendar"),
    privacy: t("privacy.title"), agents: t("agents.nav"), connections: t("nav.connections"), server: ts("label"), danger: t("danger.title"),
  };
  // Only the owner of a self-hosted server has the Server section; anyone else's #server link opens the first one.
  const isOwner = owner.value.state !== "none";
  const active: SettingsSection = section === "server" && !isOwner ? "appearance" : section ?? "appearance";
  const mode = (m: string) => reviewModes().find((x) => x.value === m)?.short ?? "";
  const content: Record<SettingsSection, ReactNode> = {
    appearance: (<>
      <Section id="appearance" title={t("appearance.title")}>
        <Rows>
          <Row title={t("appearance.theme")} detail={t("appearance.themeHint")} wrap>
            <Seg<Theme>
              label={t("appearance.theme")} value={theme} onChange={(th) => { applyTheme(th); setTheme(th); }} className="st-seg-3"
              options={[{ value: "light", label: t("appearance.light"), icon: "sun" }, { value: "dark", label: t("appearance.dark"), icon: "moon" }, { value: "system", label: t("appearance.system"), icon: "monitor" }]}
            />
          </Row>
          <PersonaliseSetting />
        </Rows>
      </Section>

      <Section id="language" title={t("language.title")}>
        <Rows>
          <LanguagePicker />
          {/* Read-only: saved from the device in use (reminders and schedules follow it; UX-CONN-13). */}
          <Row title={t("timeZone")} detail={t("timeZoneHint")}>
            <span className="group-value" data-testid="settings-time-zone">{settings.timeZone ?? "—"}</span>
          </Row>
        </Rows>
      </Section>
    </>),
    account: (<>
      <Section id="account" title={t("account.title")}>
        <Rows>
          <Row
            leading={<span aria-hidden className="tile tile-lg st-avatar">{initial}</span>}
            title={<span data-testid="account-name">{user.name}</span>} detail={user.email}
          />
          <SignInMethodRows onPassword={() => openPassword()} />
          <DataExportRow />
          <Row icon="logout" title={t("danger.signOut")} detail={t("danger.signOutHint")}>
            <button type="button" className="btn btn-secondary btn-sm" data-testid="sign-out" onClick={() => setConfirmOut(true)}>{t("danger.signOut")}</button>
          </Row>
        </Rows>
      </Section>

      <Section id="keep-awake" title={t("account.yourVixi")}>
        <Rows>
          <Row icon="sparkle" title={instance.wokeAt ? t("account.wokeUp", { when: relativeTime(instance.wokeAt) }) : t("account.awake")}>
            <span className="badge badge-success"><span className="dot" aria-hidden />{t("account.running")}</span>
          </Row>
          <Row
            icon="clock" wrap title={<span id="awake-l">{t("keepAwake.title")}</span>}
            detail={keepAwakeActive ? t("keepAwake.pinned", { date: new Date(settings.keepAwakeUntil!).toLocaleString(locale) }) : t("keepAwake.hint")}
          >
            <Seg<KeepAwake>
              label={t("keepAwake.title")} className="st-seg-4"
              value={keepAwakeActive ? (settings.keepAwakeUntil ? closestAwake(settings.keepAwakeUntil) : "off") : "off"}
              onChange={(v) => patch("awake", { keepAwakeUntil: keepAwakeUntil(v) }, v === "off" ? t("keepAwake.maySleep") : t("keepAwake.stays", { duration: v }))}
              options={[{ value: "off", label: t("keepAwake.off") }, ...(["1h", "8h", "24h"] as const).map((v) => ({ value: v, label: t(`keepAwake.d${v}`), disabled: !canKeepAwake, hint: canKeepAwake ? undefined : t("keepAwake.proHint") }))]}
            />
          </Row>
          {!canKeepAwake && <div className="group-row"><UpgradePrompt feature="keepAwake" /></div>}
          <Row
            icon="memory" wrap title={<span id="compaction-l">{t("compaction.title")}</span>}
            info={t("compaction.hint")}
          >
            <Seg<string>
              label={t("compaction.title")} className="st-seg-5"
              value={String(settings.compactionLimit ?? DEFAULT_COMPACTION_LIMIT)}
              onChange={(v) => { const n = Number(v); if (Number.isFinite(n)) void setCompactionLimit(n); }}
              options={COMPACTION_LIMIT_PRESETS.map((v) => ({ value: String(v), label: `${Math.round(v / 1000)}k` }))}
            />
          </Row>
        </Rows>
      </Section>

      {billing && (
        <Section id="plan" title={t("plan.title")}>
          <Rows>
            <Row
              icon="card"
              title={<span data-testid="settings-plan">{t("plan.name", { summary: billingSummary(billing) })}</span>}
              detail={<>
                {t("plan.intelligence", { level: planLevel(billing.plan) })}
                {billing.nextCharge && <> · {t("plan.nextCharge", { price: formatPlanPrice(billing.nextCharge.amountMinor), date: formatDay(billing.nextCharge.at, locale) })}</>}
                {billing.cancelAtPeriodEnd && <> · {t("plan.ends", { date: formatDay(billing.currentPeriodEnd, locale) })}</>}
              </>}
            >
              <Link href="/app/billing" className="btn btn-secondary btn-sm" data-testid="settings-billing-link">{billing.plan === "free" ? t("plan.upgrade") : t("plan.billing")}</Link>
            </Row>
          </Rows>
        </Section>
      )}

      <WorkSettingsCard />
      <SchoolSettingsCard />
    </>),
    approvals: (<>
      <Section id="review" title={t("approvals.title")} info={<>
        <span className="block">{t("approvals.description")}</span>
        {reviewModes().map((r) => <span key={r.value} className="mt-2 block" data-testid={`review-about-${r.value}`}><span className="block font-medium text-text">{r.short}</span>{brandCopy(r.description)}</span>)}
      </>}>
        <div className="pg-stack">
          {ceiling && ceiling !== "auto" && (
            <p className="card note p-4" data-testid="review-ceiling">
              <Icon name="shield" className="" />
              <span>{t.rich(looser(settings.reviewMode) ? "approvals.ceilingOverride" : "approvals.ceiling", { org: org.cur!.org.name, mode: mode(ceiling), mine: mode(settings.reviewMode), b: (c) => <span className="font-medium text-text">{c}</span> })}</span>
            </p>
          )}
          <div role="radiogroup" aria-label={t("approvals.modeLabel")} className="group">
            {reviewModes().map((r) => {
              const on = settings.reviewMode === r.value;
              return (
                <button
                  key={r.value} type="button" role="radio" aria-checked={on} data-testid={`review-${r.value}`} disabled={saving === "review" || (looser(r.value) && !on)} title={looser(r.value) ? t("approvals.looser") : brandCopy(r.description)}
                  onClick={() => { if (!on) void setReviewMode(r.value, r.label); }}
                  className="group-row st-pick"
                >
                  <span aria-hidden className="tile"><Icon name={MODE_ICON[r.value] ?? "shield"} className="" /></span>
                  <span className="pg-row-text">
                    <span className="group-title">{r.short}</span>
                    <span className="group-detail">{ux(`mode.${r.value}`)}</span>
                  </span>
                  <Icon name="check" className="menu-check st-pick-mark" />
                </button>
              );
            })}
          </div>
          <div className="group" data-testid="approval-floors">
            <button type="button" className="group-row" aria-expanded={floorsOpen} aria-controls="approval-floors-list" onClick={() => setFloorsOpen((o) => !o)}>
              <span aria-hidden className="tile"><Icon name="lock" className="" /></span>
              <span className="pg-row-text"><span className="group-title">{t("approvals.floors")}</span></span>
              <span className="group-value tabular-nums">{approvalFloors().length}</span>
              <Icon name="chevron-down" className="st-caret" />
            </button>
            <div id="approval-floors-list" className="vx-collapse" data-open={floorsOpen}>
              <div inert={!floorsOpen}>
                <div className="st-floors-body">
                  <ul className="st-floors">
                    {approvalFloors().map((f) => <li key={f}>{brandCopy(f)}</li>)}
                  </ul>
                  <p className="group-detail mt-3">{t.rich("approvals.floorsAuto", { a: (c) => <a href="#auto-mode" className="link">{c}</a> })}</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Section>

      <AutoModeCard />
    </>),
    spending: (<>
      <Section id="spend" title={t("spend.title")} description={t("spend.description")}>
        <form onSubmit={saveCaps}>
          <Rows>
            <Row title={t("spend.perPurchase")} htmlFor="cap-per">
              <input id="cap-per" type="number" min={0} step="1" inputMode="decimal" className="input input-sm st-num" value={caps.per} onChange={(e) => setCaps({ ...caps, per: e.target.value })} onBlur={() => setCapsTouched(true)} aria-invalid={(capsTouched && capsBad === "per") || undefined} />
            </Row>
            <Row title={t("spend.perMonth")} htmlFor="cap-month">
              <input id="cap-month" type="number" min={0} step="1" inputMode="decimal" className="input input-sm st-num" value={caps.month} onChange={(e) => setCaps({ ...caps, month: e.target.value })} onBlur={() => setCapsTouched(true)} aria-invalid={(capsTouched && capsBad === "month") || undefined} />
            </Row>
            <Row title={t("spend.currency")} htmlFor="cap-cur">
              <select id="cap-cur" className="select input-sm st-num" value={caps.currency} onChange={(e) => setCaps({ ...caps, currency: e.target.value })}>
                {["CAD", "USD", "EUR", "GBP", "AUD"].map((c) => <option key={c}>{c}</option>)}
              </select>
            </Row>
          </Rows>
          <div className="st-form-foot">
            {capsTouched && capsProblem
              ? <p className="field-error st-foot-error" role="alert" data-testid="caps-problem">{capsProblem}</p>
              : <p className="group-detail">{t("spend.now", { per: money(settings.spendCapPerTxn, settings.currency), month: money(settings.spendCapMonthly, settings.currency) })}</p>}
            <button type="submit" className="btn btn-primary" disabled={saving === "caps" || !capsDirty || (capsTouched && !!capsProblem)}>{saving === "caps" && <Spinner />}{common("save")}</button>
          </div>
        </form>
      </Section>

      <RoutePreference
        order={settings.paymentRoutes ?? DEFAULT_ROUTE_ORDER} saving={saving === "routes"}
        onChange={(next) => patch("routes", { paymentRoutes: next }, t("spend.routesSaved"))}
      />

      <Rows className="mt-8">
        <Row icon="card" href="/app/payments" title={t("spend.methods")} detail={t("spend.methodsHint")} testid="settings-payments-link" />
      </Rows>
    </>),
    usage: <Suspense fallback={<Skeleton className="h-72 w-full rounded-lg" />}><UsageSection /></Suspense>,
    notifications: <DeviceNotificationsCard />,
    calendar: <Suspense fallback={<Skeleton className="h-40 w-full rounded-lg" />}><CalendarSettingsSection /></Suspense>,
    privacy: (<>
      <Section id="privacy" title={t("privacy.title")}>
        <Rows>
          {/* Devices sits in the desktop rail; on phones (no tab for it) this row is the way in. */}
          <Row icon="devices" href="/app/devices" title={t("devicesRow.title")} detail={t("devicesRow.body")} testid="settings-devices-link" />
          <Row icon="shield" href="/app/activity" title={t("privacy.activity")} detail={t("privacy.activityHint")} testid="settings-activity-link" />
          <Row id="report-problem" icon="bubble" onClick={openReport} title={t("privacy.report")} detail={t("privacy.reportHint")} testid="report-problem" />
        </Rows>
      </Section>
      <LocalRunnerCard />
      <ThisComputerCard />
      <FullAccessCard />
      <AppUpdatesCard />
    </>),
    agents: (<Suspense fallback={<Skeleton className="h-40 w-full rounded-lg" />}><AgentsSettings /></Suspense>),
    connections: (<>
      <Section id="connections" title={t("nav.connections")}>
        <Rows>
          <Row icon="plug" href="/app/connections" title={t("nav.connections")} detail={t("nav.connectionsHint")} testid="settings-connections-link" />
        </Rows>
      </Section>

      <Section id="coding" title={t("coding.title")} description={t("coding.description")}>
        <Rows>
          {engine?.needsChoice && <p className="group-row note" role="status"><Icon name="info" className="" />{t("coding.choose")}</p>}
          <Row
            icon="code" wrap title={t("coding.default")}
            detail={<span data-testid="engine-current">
              {t.rich("coding.using", { engine: engineName(engine?.engine), b: (c) => <strong className="font-medium text-text">{c}</strong> })}
              {(!connected.claude_code || !connected.codex) && <> {t.rich(!connected.claude_code && !connected.codex ? "coding.connectBoth" : !connected.claude_code ? "coding.connectClaude" : "coding.connectCodex", { link: (c) => <Link href="/app/connections" className="link">{c}</Link> })}</>}
            </span>}
          >
            <Seg
              label={t("coding.default")} className="st-seg-2"
              value={(settings.codingDefaultEngine && connected[settings.codingDefaultEngine] ? settings.codingDefaultEngine : "") as "claude_code" | "codex" | ""}
              onChange={(v) => patch("engine", { codingDefaultEngine: v as "claude_code" | "codex" }, t("coding.nowDefault", { engine: engineName(v) }))}
              options={[
                { value: "claude_code", label: "Claude Code", disabled: !connected.claude_code, hint: connected.claude_code ? undefined : t("coding.connectClaudeFirst") },
                { value: "codex", label: "Codex", disabled: !connected.codex, hint: connected.codex ? undefined : t("coding.connectCodexFirst") },
              ]}
            />
          </Row>
          <Row icon="people" title={t("coding.bestOfTwo")} htmlFor="best-of-two" detail={t("coding.bestOfTwoHint")}>
            <Toggle id="best-of-two" label={t("coding.bestOfTwo")} checked={settings.bestOfTwo} onChange={(v) => patch("best", { bestOfTwo: v })} disabled={saving === "best" || (!canBestOfTwo && !settings.bestOfTwo)} />
          </Row>
          {!canBestOfTwo && <div className="group-row"><UpgradePrompt feature="bestOfTwo" /></div>}
        </Rows>
      </Section>

      <Section id="vault" title={t("vault.title")} description={t("vault.description")}>
        <Rows>
          <Row icon="memory" href="/app/memory" title={t("vault.memoriesLink")} detail={t("vault.memoriesHint")} testid="settings-memory-link" />
        </Rows>
      </Section>

      <Section id="vault-saved" title={<span className="flex items-center gap-2">{t("vault.saved")}{vault && vault.length > 0 && <span className="badge">{vault.length}</span>}</span>}>
        {vaultErr && <ErrorBox onRetry={loadVault}>{vaultErr}</ErrorBox>}
        {vault === null && !vaultErr && <Skeleton className="h-[52px] w-full rounded-lg" />}
        {vault?.length === 0 && <EmptyCard icon="key" title={t("vault.empty")} />}
        {vault && vault.length > 0 && (
          <ul className="group vx-fade" data-testid="vault">
            {vault.map((v) => (
              <li key={v.id} className="group-row">
                <span aria-hidden className="tile"><Icon name="key" className="" /></span>
                <span className="pg-row-text">
                  <span className="group-title">{serviceName(v.service)}{v.name && v.name !== v.service && <span className="font-normal text-muted"> · {v.name}</span>}</span>
                  <span className="group-detail">{t("vault.meta", { saved: relativeTime(v.createdAt), used: relativeTime(v.lastUsedAt) })}</span>
                </span>
                <span className="pg-row-end"><button type="button" className="btn btn-ghost btn-sm" onClick={() => setRemoving(v)}>{common("delete")}</button></span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>),
    server: <ServerSettings owner={owner} />,
    danger: (<>
      <Section id="danger" title={t("danger.title")}>
        <Rows>
          {org.cur && (
            <Row title={t("danger.leave")} detail={t("danger.leaveHint", { org: org.cur.org.name })}>
              <button type="button" className="btn btn-danger-outline btn-sm" data-testid="leave-org" onClick={async () => {
                if (!(await askConfirm({ title: t("danger.leaveConfirm", { org: org.cur!.org.name }), confirmLabel: t("danger.leaveButton"), danger: true }))) return;
                try { await client.work.leaveOrg(); setOrg(null); toast(t("danger.left", { org: org.cur!.org.name }), "success"); }
                catch (e) { toast(errorMessage(e), "error"); }
              }}>{t("danger.leaveButton")}</button>
            </Row>
          )}
          <Row title={t("danger.delete")} detail={t("danger.deleteHint")}>
            <button type="button" className="btn btn-danger-outline btn-sm" data-testid="delete-account" onClick={() => { setTypedEmail(""); setDeleteErr(null); setDeleting(true); }}>{t("danger.deleteButton")}</button>
          </Row>
        </Rows>
      </Section>
    </>),
  };

  // Find a setting by name: every section is listed with the names of the rows inside it (all already on screen in the
  // user's language), so "theme" or "time zone" leads to the section that holds it.
  const FIND: Record<SettingsSection, string[]> = {
    appearance: [t("appearance.theme"), t("appearance.light"), t("appearance.dark"), t("appearance.system"), t("language.title"), t("timeZone")],
    account: [t("account.title"), t("danger.signOut"), t("account.yourVixi"), t("keepAwake.title"), t("compaction.title"), t("plan.title")],
    approvals: [t("approvals.title"), ...reviewModes().map((r) => r.short), t("approvals.floors"), t("autoMode.title"), t("autoMode.all")],
    spending: [t("spend.perPurchase"), t("spend.perMonth"), t("spend.currency"), t("routes.title"), t("spend.methods")],
    usage: [],
    notifications: [t("notifications.thisDevice"), t("notifications.chats.all"), t("notifications.chats.done"), t("notifications.chats.question"), t("notifications.chats.approval")],
    calendar: [],
    privacy: [t("devicesRow.title"), t("privacy.activity"), t("privacy.report")],
    agents: [],
    connections: [t("coding.title"), t("coding.default"), t("coding.bestOfTwo"), t("vault.title"), t("vault.saved")],
    server: [],
    danger: [t("danger.delete")],
  };
  const needle = find.trim().toLocaleLowerCase(locale);
  const has = (s: string) => s.toLocaleLowerCase(locale).includes(needle);
  const found = SETTINGS_SECTIONS.filter((id) => id !== "server" || isOwner)
    .map((id) => ({ id, hits: needle ? FIND[id].filter(has).slice(0, 3) : [] }))
    .filter((x) => !needle || x.hits.length > 0 || has(SECTION_LABEL[x.id]));
  const toPayments = <BackLink href="/app/payments" testid="settings-back-payments">{tp("title")}</BackLink>;

  return (
    <PageFrame wide>
      <div className={cx(section && "max-[899px]:hidden")}><PageHead title={t("title")} lead={t("description")} back={fromPayments ? toPayments : undefined} /></div>
      <div className={cx("min-[900px]:hidden", !section && "hidden")}>
        <PageHead title={SECTION_LABEL[active]} titleTestid="settings-section-title" back={fromPayments ? toPayments : <BackLink onClick={closeSection} testid="settings-back">{t("title")}</BackLink>} />
      </div>
      {error && <div className="sticky top-3 z-10 mt-4 vx-rise"><ErrorBox>{error}</ErrorBox></div>}
      <div className="pg-split" data-section={active} data-open={!!section}>
        <nav aria-label={t("title")} className={cx("pg-split-nav pg-pop", section && "max-[899px]:hidden")} data-testid="settings-nav">
          <form className="st-find" role="search" onSubmit={(e) => { e.preventDefault(); const first = found[0]; if (first) { openSection(first.id); setFind(""); } }}>
            <SearchField id="settings-search" value={find} onChange={setFind} label={ux("searchSettings")} placeholder={ux("searchSettings")} clearLabel={tk("clearSearch")} testId="settings-search" />
          </form>
          {needle && found.length === 0 && <p className="menu-note" role="status" data-testid="settings-search-none">{tk("noMatch", { q: find.trim() })}</p>}
          <ul className="pg-nav">
            {found.map(({ id, hits }) => (
              <li key={id}>
                <a href={`#${id}`} className="menu-item" data-active={active === id} aria-current={section === id || (!section && id === "appearance") ? "page" : undefined} data-testid={`settings-nav-${id}`} onClick={(e) => { e.preventDefault(); openSection(id); setFind(""); }}>
                  <span aria-hidden className="tile tile-sm st-nav-tile"><Icon name={SECTION_ICON[id]} className="" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{SECTION_LABEL[id]}</span>
                    {hits.length > 0 && <span className="group-detail block truncate" data-testid="settings-search-hits">{hits.join(", ")}</span>}
                  </span>
                  <Icon name="chevron-right" className="pg-row-chev min-[900px]:hidden" />
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className={cx("pg-split-pane min-w-0", !section && "max-[899px]:hidden")}>
          <div key={active} className="pg-push" data-testid={`settings-pane-${active}`}>{content[active]}</div>
        </div>
      </div>

      <Modal
        open={!!removing} size="sm" onClose={() => setRemoving(null)} title={t("vault.deleteTitle", { service: removing ? serviceName(removing.service) : "" })}
        description={removing && disconnectsCard(removing.service) ? t("vault.deleteConnectionHint", { service: serviceName(removing.service) }) : t("vault.deleteHint")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setRemoving(null)}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" onClick={async () => {
            const v = removing; setRemoving(null);
            if (!v) return;
            try {
              await client.deleteVaultItem(v.id); setVault((l) => l?.filter((x) => x.id !== v.id) ?? null); toast(t("vault.deleted"));
              if (CONNECTIONS.some((c) => c.id === v.service)) bumpConnections();
            } catch (e) { toast(errorMessage(e), "error"); }
          }}>{common("delete")}</button>
        </>}
      />
      <Modal
        open={deleting} size="sm" onClose={() => !deleteBusy && setDeleting(false)} title={t("deleteModal.title")}
        description={t("deleteModal.description")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setDeleting(false)} disabled={deleteBusy}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" data-testid="delete-account-confirm" disabled={deleteBusy || !emailMatches(typedEmail, user.email) || !deleteProof.trim() || deleteErr?.unsupported} onClick={() => void deleteAccount()}>{deleteBusy && <Spinner />}{t("deleteModal.confirm")}</button>
        </>}
      >
        <label htmlFor="delete-email" className="label">{t("deleteModal.email", { email: user.email })}</label>
        <input id="delete-email" className="input" type="email" autoComplete="off" value={typedEmail} onChange={(e) => setTypedEmail(e.target.value)} />
        <label htmlFor="delete-proof" className="label mt-4">{t("deleteModal.proof")}</label>
        <input id="delete-proof" className="input" type="password" autoComplete="current-password" value={deleteProof} onChange={(e) => setDeleteProof(e.target.value)} data-testid="delete-account-proof" aria-invalid={deleteErr && !deleteErr.unsupported ? true : undefined} />
        {deleteErr && (
          <p className="field-error" role="alert" data-testid="delete-account-error">
            {deleteErr.message}{deleteErr.unsupported && <> <a className="link" href={`mailto:support@tavix.dev?subject=${encodeURIComponent("Delete my Vixi AI account")}`}>{t("deleteModal.emailSupport")}</a></>}
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-fs-13">
          <button type="button" className="link" data-testid="delete-account-send-code" onClick={() => { setDeleteErr(null); client.sendDeleteCode().then(() => setCodeSent(true)).catch((e) => setDeleteErr({ unsupported: false, message: errorMessage(e) })); }}>{codeSent ? t("deleteModal.codeSent") : t("deleteModal.sendCode")}</button>
          <a href="#data" className="link" data-testid="delete-export-first" onClick={() => setDeleting(false)}>{t("deleteModal.exportFirst")}</a>
        </div>
      </Modal>
      <Modal
        open={confirmOut} size="sm" onClose={() => setConfirmOut(false)} title={t("signOutModal.title")} description={t("signOutModal.description")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setConfirmOut(false)}>{common("cancel")}</button>
          <button type="button" className="btn btn-primary" onClick={() => { setConfirmOut(false); void signOut(); }}>{t("danger.signOut")}</button>
        </>}
      />
    </PageFrame>
  );
}

const ROUTE_ICON: Record<RouteKind, string> = { network_token: "card", merchant_api: "plane", merchant_account: "store" };

/** Settings → Spending → "Payment preference": the order routes are offered (first available = preselected). Drag the handle, or focus it and press the arrow keys. */
function RoutePreference({ order, saving, onChange }: { order: readonly RouteKind[]; saving: boolean; onChange: (next: RouteKind[]) => void }) {
  const t = useT("app.settings.routes");
  // Moving an item re-renders the list; keep keyboard focus on the moved item's handle.
  const refs = useRef(new Map<RouteKind, HTMLButtonElement | null>());
  const rows = useRef(new Map<RouteKind, HTMLLIElement | null>());
  const [focus, setFocus] = useState<RouteKind | null>(null);
  const [drag, setDrag] = useState<{ kind: RouteKind; from: number; dy: number; to: number; y0: number } | null>(null);
  useEffect(() => {
    if (!focus) return;
    refs.current.get(focus)?.focus();
    setFocus(null);
  }, [order, focus]);
  function commit(kind: RouteKind, to: number) {
    const from = order.indexOf(kind);
    if (saving || to === from || to < 0 || to >= order.length) return;
    const next = order.filter((k) => k !== kind);
    next.splice(to, 0, kind);
    setFocus(kind);
    onChange(next);
  }
  function onMove(e: React.PointerEvent, kind: RouteKind) {
    if (!drag || drag.kind !== kind) return;
    const dy = e.clientY - drag.y0;
    const rowH = rows.current.get(kind)?.offsetHeight ?? 64;
    const to = Math.max(0, Math.min(order.length - 1, drag.from + Math.round(dy / rowH)));
    setDrag({ ...drag, dy, to });
  }
  function endDrag(kind: RouteKind, apply: boolean) {
    const d = drag;
    setDrag(null);
    if (apply && d && d.kind === kind) commit(kind, d.to);
  }
  return (
    <Section id="payment-routes" title={<span id="payment-routes-h">{t("title")}</span>} info={<><span className="block">{t("description")}</span><span className="mt-2 block">{t("note")}</span></>}>
      <ol className="group st-routes" aria-labelledby="payment-routes-h" data-testid="route-preference">
        {order.map((k, i) => {
          const dragging = drag?.kind === k;
          const shift = drag && !dragging ? (i > drag.from && i <= drag.to ? -1 : i < drag.from && i >= drag.to ? 1 : 0) : 0;
          const name = routeNames()[k].title;
          return (
            <li
              key={k} ref={(el) => { rows.current.set(k, el); }} data-testid="route-pref-row" data-route={k} data-dragging={dragging || undefined}
              className="group-row st-route"
              style={{ transform: dragging ? `translateY(${drag.dy}px)` : shift ? `translateY(${shift * 100}%)` : undefined }}
            >
              <span className="tile st-route-n" aria-hidden>{i + 1}</span>
              <span className="pg-row-text">
                <span className="group-title flex flex-wrap items-center gap-x-2 gap-y-1"><span className="flex min-w-0 items-start gap-2"><Icon name={ROUTE_ICON[k]} className="mt-0.5 size-4 shrink-0 text-muted" /><span className="min-w-0">{name}</span></span>{i === 0 && <span className="badge badge-accent">{t("first")}</span>}</span>
                <span className="group-detail">{brandCopy(routeNames()[k].description)}</span>
              </span>
              <button
                type="button" ref={(el) => { refs.current.set(k, el); }}
                className="icon-btn icon-btn-lg st-grip"
                aria-label={t("reorder", { name })} title={t("reorderTitle")} data-testid="route-pref-handle"
                onPointerDown={(e) => { if (saving) return; e.currentTarget.setPointerCapture(e.pointerId); setDrag({ kind: k, from: i, dy: 0, to: i, y0: e.clientY }); }}
                onPointerMove={(e) => onMove(e, k)} onPointerUp={() => endDrag(k, true)} onPointerCancel={() => endDrag(k, false)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowUp") { e.preventDefault(); commit(k, i - 1); }
                  else if (e.key === "ArrowDown") { e.preventDefault(); commit(k, i + 1); }
                }}
              ><Icon name="grip" className="" /></button>
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

function closestAwake(until: string): KeepAwake {
  const h = (Date.parse(until) - Date.now()) / 3600_000;
  return h > 8 ? "24h" : h > 1 ? "8h" : "1h";
}
