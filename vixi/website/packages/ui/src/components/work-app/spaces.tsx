"use client";
// Spaces: containers of knowledge with an audience and a classification (two-key rule: source ACL AND space).
import Link from "../../platform/router";
import { useParams, usePathname, useRouter, useSearchParams } from "../../platform/router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OrgGroup, OrgMember, Source, SourceProvider, Space, SpaceClassification, SpaceDetail as SpaceDetailDto, SpaceKind, SpaceMember, SpaceRole } from "@hermes/client";
import { formatBytes } from "@hermes/client";
import { sourceLabel } from "./work-data";
import { UPLOAD_ACCEPT, addUploads, fileKey, type Rejected } from "./upload";
import { DropZone } from "../drop-zone";
import { errorMessage } from "../../lib/hermes";
import { Modal, Spinner, Toggle, cx } from "../ui";
import { Glyph } from "./glyphs";
import { Btn, CLASS_LABEL, EmptyState, Field, Head, LoadingCards, LoadingRows, Loader, PROVIDER, Page, Pill, Section, Seg, ago, useAction, useLoad } from "./kit";
import { useWork } from "./org";
import { useConnections } from "../../lib/connections";
import { useConnectFlow } from "../app/connect-flow";
import { useT } from "../i18n/provider";
import { NotionWebhookStatus } from "./notion-webhook";
import type { Translator } from "../../lib/i18n/format";

// Labels and one-line descriptions live in app.work.spaces.kind.<kind>.{label,sub}.
const KIND: Record<SpaceKind, { glyph: string }> = {
  class: { glyph: "group" }, company: { glyph: "admin" }, team: { glyph: "group" },
  restricted: { glyph: "lock" }, shared: { glyph: "link" }, personal: { glyph: "users" },
};
const classTone = (c: SpaceClassification) => (c === "restricted" ? "bad" : c === "confidential" ? "warn" : undefined);

export function SpacesPage() {
  const t = useT("app.work.spaces");
  const { client, can } = useWork();
  const spaces = useLoad(() => client.work.spaces(), [client]);
  const [creating, setCreating] = useState(false);
  const order: SpaceKind[] = ["company", "team", "restricted", "shared", "personal"];
  return (
    <Page>
      <Head title={t("title")} lede={t("lede")}
        actions={can("spaces.create") ? <Btn kind="primary" icon="plus" onClick={() => setCreating(true)}>{t("newSpace")}</Btn> : undefined} />
      <Loader state={spaces} skeleton={<LoadingCards n={6} h={150} />}>
        {(list) => list.length === 0 ? <EmptyState icon="spaces" title={t("emptyTitle")}>{t("emptyBody")}</EmptyState> : (
          <div className="flex flex-col">
            {order.filter((k) => list.some((s) => s.kind === k)).map((k) => (
              <Section key={k} title={t(`kind.${k}.label`)} sub={t(`kind.${k}.sub`)}>
                <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 vx-stagger">
                  {list.filter((s) => s.kind === k).map((s) => <SpaceCard key={s.id} s={s} />)}
                </ul>
              </Section>
            ))}
          </div>
        )}
      </Loader>
      <CreateSpaceDialog open={creating} onClose={() => setCreating(false)} />
    </Page>
  );
}

function SpaceCard({ s }: { s: Space }) {
  const t = useT("app.work.spaces");
  const { who } = useWork();
  const locked = s.role === null;
  return (
    <li>
      <Link href={`/app/work/spaces/${s.id}`} className="card p-4 wk-card-link flex h-full flex-col gap-3" data-testid="space-card">
        <div className="flex items-start gap-3">
          <span className="tile tile-lg"><Glyph name={KIND[s.kind].glyph} /></span>
          <div className="min-w-0 flex-1">
            <p className="font-medium">{s.name}</p>
            <p className="text-fs-13 text-muted line-clamp-2">{s.description || t(`kind.${s.kind}.sub`)}</p>
          </div>
        </div>
        <div className="mt-auto flex flex-wrap items-center gap-1.5">
          <Pill tone={classTone(s.classification)}>{CLASS_LABEL[s.classification]}</Pill>
          {locked ? <Pill icon="lock">{t("notMember")}</Pill> : <Pill>{t(`role.${s.role === "owner" ? "owner" : s.role === "editor" ? "editor" : "reader"}`)}</Pill>}
          {!s.discoverable && s.kind !== "personal" && <Pill icon="eye">{t("hiddenFromHints")}</Pill>}
        </div>
        <p className="text-xs text-faint-text">{t("ownerCreated", { owner: who(s.ownerId), ago: ago(s.createdAt) })}</p>
      </Link>
    </li>
  );
}

function CreateSpaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT("app.work.spaces.create");
  const tk = useT("app.work.spaces.kind");
  const common = useT("app.common");
  const { client, toast } = useWork();
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<Exclude<SpaceKind, "personal">>("team");
  const [classification, setClassification] = useState<SpaceClassification>("internal");
  const [discoverable, setDiscoverable] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setName(""); setDescription(""); setKind("team"); setClassification("internal"); setDiscoverable(true); setError(null); } }, [open]);
  useEffect(() => { if (kind === "restricted") setClassification("restricted"); }, [kind]);
  async function create() {
    if (!name.trim()) { setError(t("nameRequired")); return; }
    setBusy(true); setError(null);
    try {
      const s = await client.work.createSpace({ name: name.trim(), ...(description.trim() ? { description: description.trim() } : {}), kind, classification, ...(kind === "restricted" ? {} : { discoverable }) });
      toast(t("created", { name: s.name }), "success");
      onClose();
      router.push(`/app/work/spaces/${s.id}`);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={open} onClose={onClose} title={t("title")} description={t("description")}
      footer={<><button type="button" className="btn btn-ghost" onClick={onClose}>{common("cancel")}</button><Btn kind="primary" busy={busy} onClick={create}>{t("submit")}</Btn></>}>
      <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <Field label={t("name")} htmlFor="sp-name" error={error && !name.trim() ? error : null}><input id="sp-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder={t("namePlaceholder")} /></Field>
        <Field label={t("descriptionLabel")} htmlFor="sp-desc"><input id="sp-desc" className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("descriptionPlaceholder")} /></Field>
        <div className="wk-field">
          <p className="label" id="sp-kind">{t("whoFor")}</p>
          <Seg label={t("whoFor")} value={kind} onChange={setKind} options={(["team", "company", "restricted", "shared"] as const).map((k) => ({ value: k, label: tk(`${k}.label`) }))} />
          <p className="field-help">{t("kindHelp", { sub: tk(`${kind}.sub`) })}</p>
        </div>
        <Field label={t("classification")} htmlFor="sp-class" help={t("classificationHelp")}>
          <select id="sp-class" className="select" value={classification} onChange={(e) => setClassification(e.target.value as SpaceClassification)} disabled={kind === "restricted"}>
            {(["public", "internal", "confidential", "restricted"] as const).map((c) => <option key={c} value={c}>{CLASS_LABEL[c]}</option>)}
          </select>
        </Field>
        <div className="wk-field flex items-start justify-between gap-4">
          <div>
            <p className="label !mb-0.5" id="sp-disc-l">{t("hintsLabel")}</p>
            <p className="field-help !mt-0">{kind === "restricted" ? t("hintsRestricted") : t("hintsHelp")}</p>
          </div>
          <Toggle checked={kind !== "restricted" && discoverable} onChange={setDiscoverable} label={t("hintsLabel")} disabled={kind === "restricted"} />
        </div>
        {error && name.trim() && <p className="field-help text-danger-text" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}

// ---------- detail ----------
export function SpaceDetail() {
  const { id } = useParams<{ id: string }>();
  const { client } = useWork();
  const space = useLoad(() => client.work.space(id), [client, id]);
  // ?add=<provider> (from Exposure's "Add Google Drive") opens Add source on that provider's form.
  const addParam = useSearchParams().get("add");
  const syncing = space.data?.sources?.some((s) => s.status === "syncing");
  useEffect(() => {
    if (!syncing) return;
    const t = setInterval(() => void space.reload(), 1500);
    return () => clearInterval(t);
  }, [syncing, space.reload]);
  return (
    <Page>
      <Loader state={space} skeleton={<><div className="skel h-8 w-56" /><div className="skel mt-3 h-4 w-96 max-w-full" /><LoadingRows n={3} className="mt-8" /></>}>
        {(s) => <SpaceBody s={s} addParam={addParam} onChange={(x) => space.setData((d) => ({ ...d!, ...x }))} reload={space.reload} />}
      </Loader>
    </Page>
  );
}

function SpaceBody({ s, addParam, onChange, reload }: { s: SpaceDetailDto; addParam: string | null; onChange: (s: Partial<SpaceDetailDto>) => void; reload: () => Promise<void> }) {
  const t = useT("app.work.spaces.detail");
  const tk = useT("app.work.spaces.kind");
  const tAdd = useT("app.work.spaces.add");
  const { client, can, toast } = useWork();
  const router = useRouter();
  const pathname = usePathname();
  const editor = s.role === "owner" || s.role === "editor" || (s.kind !== "personal" && can("org.manage"));
  const docs = s.sources.reduce((n, x) => n + (x.documents ?? 0), 0);
  // false: closed; null: the source-type grid; a provider: that provider's form.
  const [adding, setAdding] = useState<SourceProvider | null | false>(false);
  const { busy, run } = useAction();
  const fail = (m: string) => toast(m, "error");
  const uploader = useSpaceUpload(s, reload);
  useEffect(() => {
    if (!addParam) return;
    if (editor && SOURCE_TYPES.some((x) => x.id === addParam && !x.soon)) setAdding(addParam as SourceProvider);
    router.replace(pathname);
  }, [addParam, editor, router, pathname]);
  // Dropping files anywhere on the page uploads them straight away; batches dropped while one runs wait their turn.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const dropped = (incoming: File[]) => {
    const { files, rejected } = addUploads([], incoming);
    for (const m of rejectionMessages(rejected, tAdd)) toast(m, "error");
    if (files.length) queue.current = queue.current.then(() => uploader.upload(files));
  };
  const addButton = editor ? <Btn size="sm" kind="primary" icon="plus" onClick={() => setAdding(null)}>{t("addSource")}</Btn> : undefined;
  return (
    <>
      <Head back={{ href: "/app/work/spaces", label: t("back") }} title={s.name} lede={s.description || tk(`${s.kind}.sub`)}
        actions={<div className="flex flex-wrap gap-1.5"><Pill icon={KIND[s.kind].glyph}>{tk(`${s.kind}.label`)}</Pill><Pill tone={classTone(s.classification)}>{CLASS_LABEL[s.classification]}</Pill></div>} />
      {s.role === null && s.kind !== "personal" && (
        <p className="banner mb-6"><Glyph name="lock" />{t("adminNotMember")}</p>
      )}
      <DropZone onFiles={dropped} disabled={!editor} title={t("dropTitle", { space: s.name })} hint={tAdd("filesHelp")} className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start">
        <div className="min-w-0">
          <Section title={t("sources")} sub={t("sourcesSub", { count: docs })}
            action={s.sources.length ? addButton : undefined}>
            {uploader.progress && (
              <p className="banner mb-3" data-testid="uploading-row"><Spinner className="size-4" label={t("uploading", uploader.progress)} />{t("uploading", uploader.progress)}</p>
            )}
            {s.sources.length === 0 ? (
              <EmptyState icon="folder" title={t("noSources")} action={editor ? (
                <div className="flex flex-wrap justify-center gap-2">
                  <Btn size="sm" kind="primary" icon="upload" onClick={() => setAdding("upload")}>{t("uploadFiles")}</Btn>
                  <Btn size="sm" kind="secondary" icon="plus" onClick={() => setAdding(null)}>{t("addSource")}</Btn>
                </div>
              ) : undefined}>{t("noSourcesBody")}{editor && <span className="mt-1 block">{t("dropHere")}</span>}</EmptyState>
            ) : (
              <ul className="group" data-testid="sources">
                {s.sources.map((src) => <SourceRow key={src.id} src={src} editor={editor} busy={busy}
                  onSync={() => run(`s${src.id}`, async () => { await client.work.syncSource(src.id); await reload(); }, fail)}
                  onRemove={() => run(`r${src.id}`, async () => { await client.work.removeSource(src.id); toast(t("removed", { name: sourceLabel(src) })); await reload(); }, fail)} />)}
              </ul>
            )}
          </Section>
        </div>
        <aside className="min-w-0">
          <Section title={t("settings")}>
            <div className="card p-4 space-y-4">
              <Field label={t("classification")} htmlFor="sd-class">
                <select id="sd-class" className="select" value={s.classification} disabled={!editor || s.kind === "restricted" || busy === "class"}
                  onChange={(e) => run("class", async () => { onChange(await client.work.updateSpace(s.id, { classification: e.target.value as SpaceClassification })); toast(t("classificationUpdated"), "success"); }, fail)}>
                  {(["public", "internal", "confidential", "restricted"] as const).map((c) => <option key={c} value={c}>{CLASS_LABEL[c]}</option>)}
                </select>
              </Field>
              {s.kind !== "personal" && (
                <div className="flex items-start justify-between gap-3">
                  <div><p className="text-sm font-medium">{t("hintsLabel")}</p><p className="field-help !mt-0.5">{s.kind === "restricted" ? t("hintsRestricted") : t("hintsHelp")}</p></div>
                  <Toggle checked={s.discoverable} label={t("hintsLabel")} disabled={!editor || s.kind === "restricted" || busy === "disc"}
                    onChange={(v) => run("disc", async () => onChange(await client.work.updateSpace(s.id, { discoverable: v })), fail)} />
                </div>
              )}
            </div>
          </Section>
          {s.kind !== "personal" && <MembersCard s={s} editor={editor} onChange={onChange} />}
        </aside>
      </DropZone>
      <AddSourceDialog open={adding !== false} initialType={adding || null} space={s} upload={uploader.upload}
        onClose={() => setAdding(false)} onAdded={() => { setAdding(false); void reload(); }} />
    </>
  );
}

function SourceRow({ src, editor, busy, onSync, onRemove }: { src: Source; editor: boolean; busy: string | null; onSync: () => void; onRemove: () => void }) {
  const t = useT("app.work.spaces.source");
  const common = useT("app.common");
  const p = PROVIDER[src.provider] ?? PROVIDER.web!;
  return (
    <li className="group-row flex-wrap" data-testid="source-row" data-status={src.status}>
      <span className="tile"><Glyph name={p.glyph} /></span>
      <div className="min-w-0 flex-1 basis-[180px]">
        <p className="group-title truncate">{sourceLabel(src)}</p>
        <p className={cx("group-detail flex items-center gap-1.5", src.status === "error" && "!text-danger")}>
          {src.status === "syncing" ? <><span className="dot wk-dot-live text-accent" />{t("syncing")}</> :
            src.status === "error" ? <><Glyph name="alert" className="size-3.5" />{src.error}</> :
            src.status === "paused" ? <>{t("paused")}</> :
            <><span className="dot text-success" />{src.lastSyncedAt ? t("rowSynced", { label: p.label, ago: ago(src.lastSyncedAt), count: src.documents ?? 0 }) : t("row", { label: p.label, count: src.documents ?? 0 })}</>}
        </p>
      </div>
      {editor && src.provider === "notion" && <NotionWebhookStatus src={src} />}
      {editor && (
        <div className="flex gap-1">
          <Btn size="sm" kind="ghost" icon="refresh" onClick={onSync} busy={busy === `s${src.id}`} disabled={src.status === "syncing"}>{src.status === "error" ? common("retry") : t("syncNow")}</Btn>
          <Btn size="sm" kind="ghost" icon="trash" onClick={onRemove} busy={busy === `r${src.id}`} aria-label={t("remove", { name: sourceLabel(src) })} />
        </div>
      )}
    </li>
  );
}

function MembersCard({ s, editor, onChange }: { s: SpaceDetailDto; editor: boolean; onChange: (s: Partial<SpaceDetailDto>) => void }) {
  const t = useT("app.work.spaces.members");
  const common = useT("app.common");
  const { client, toast, can, cur, who, groups, people: dir } = useWork();
  /** AI teammates join a Space when they're given it (Teammates › the teammate › Spaces); they show here so owners can take it back. */
  const isAgent = (m: SpaceMember) => m.principalType === "user" && dir[m.principalId ?? ""]?.kind === "agent";
  const nameOf = (m: SpaceMember) => m.principalType === "org" ? t("everyone", { org: cur.org.name }) : m.principalType === "group" ? (groups[m.principalId ?? ""] ?? t("aGroup")) : who(m.principalId, t("aPerson"));
  const [adding, setAdding] = useState(false);
  const people = useLoad(async () => (adding && can("members.read") ? Promise.all([client.work.members(), client.work.groups()]) : [[], []] as [OrgMember[], OrgGroup[]]), [adding, client]);
  const [pick, setPick] = useState("");
  const { busy, run } = useAction();
  const members = s.members;
  const save = (list: Array<Pick<SpaceMember, "principalType" | "principalId" | "role">>) => run("m", async () => { onChange({ members: await client.work.setSpaceMembers(s.id, list) }); toast(t("updated"), "success"); }, (m) => toast(m, "error"));
  const strip = (m: SpaceMember) => ({ principalType: m.principalType, principalId: m.principalId, role: m.role });
  const options = useMemo(() => {
    const [ms, gs] = people.data ?? [[], []];
    const have = new Set(members.map((m) => m.principalId));
    return [
      ...gs.filter((g) => !have.has(g.id)).map((g) => ({ v: `group:${g.id}`, l: t("groupOption", { name: g.name }) })),
      ...ms.filter((m) => m.kind === "person" && m.status === "active" && !have.has(m.userId)).map((m) => ({ v: `user:${m.userId}`, l: m.name })),
    ];
  }, [people.data, members, t]);
  return (
    <Section title={t("title")} sub={t("entries", { count: members.length })}>
      <div className="card">
        <ul className="divide-y divide-border" data-testid="space-members">
          {members.map((m, i) => (
            <li key={`${m.principalType}${m.principalId}`} className="flex items-center gap-3 px-4 py-3">
              <span className="tile"><Glyph name={m.principalType === "org" ? "admin" : m.principalType === "group" ? "group" : isAgent(m) ? "bot" : "users"} /></span>
              <span className="min-w-0 flex-1 text-sm">
                <span className="block truncate">{nameOf(m)}</span>
                {isAgent(m) && <span className="block text-xs text-muted">{t("teammate")}</span>}
              </span>
              {editor && !isAgent(m) ? (
                <select aria-label={t("roleFor", { name: nameOf(m) })} className="select input-sm w-auto" value={m.role} disabled={busy === "m"}
                  onChange={(e) => save(members.map((x, j) => (j === i ? { ...strip(x), role: e.target.value as SpaceRole } : strip(x))))}>
                  <option value="reader">{t("role.reader")}</option><option value="editor">{t("role.editor")}</option><option value="owner">{t("role.owner")}</option>
                </select>
              ) : <span className="text-xs text-muted">{t(`roleLower.${m.role}`)}</span>}
              {editor && <button type="button" className="icon-btn" aria-label={t("remove", { name: nameOf(m) })} title={t("remove", { name: nameOf(m) })} onClick={() => save(members.filter((_, j) => j !== i).map(strip))}><Glyph name="x" className="size-4" /></button>}
            </li>
          ))}
        </ul>
        {editor && (
          <div className="border-t border-border p-3">
            {!adding ? <Btn size="sm" kind="ghost" icon="plus" onClick={() => setAdding(true)}>{t("addPeople")}</Btn> : (
              <form className="flex gap-2" onSubmit={(e) => {
                e.preventDefault();
                if (!pick) return;
                const [type, pid] = pick.split(":") as ["user" | "group", string];
                save([...members.map(strip), { principalType: type, principalId: pid, role: "reader" }]);
                setPick(""); setAdding(false);
              }}>
                <label htmlFor="sp-add" className="sr-only">{t("personOrGroup")}</label>
                <select id="sp-add" className="select" value={pick} onChange={(e) => setPick(e.target.value)} autoFocus>
                  <option value="">{people.loading ? common("loading") : t("choose")}</option>
                  {options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                </select>
                <Btn size="sm" kind="primary" type="submit" disabled={!pick}>{common("add")}</Btn>
              </form>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}

/** Source types control can sync today (SUPPORTED_SOURCE_PROVIDERS); the rest are listed as coming soon. */
// Hints live in app.work.spaces.add.hint.<id>.
const SOURCE_TYPES: Array<{ id: SourceProvider; connection: string | null; soon?: boolean }> = [
  { id: "upload", connection: null },
  { id: "drive", connection: "google" },
  { id: "slack", connection: "slack" },
  { id: "notion", connection: "notion" },
  { id: "github", connection: "github" },
  { id: "confluence", connection: "atlassian" },
  { id: "jira", connection: "atlassian" },
  { id: "linear", connection: "linear" },
  { id: "web", connection: null },
  { id: "hubspot", connection: null, soon: true },
];
/** Drive folder/file ids, Slack channel ids or a Notion page id, from what people paste (links or ids). */
function sourceConfig(type: SourceProvider, value: string, tt: Translator): Record<string, unknown> | string {
  const parts = value.split(/[\s,]+/).filter(Boolean);
  if (type === "drive") {
    const ids = parts.map((p) => /\/folders\/([\w-]+)/.exec(p)?.[1] ?? /\/d\/([\w-]+)/.exec(p)?.[1] ?? (/^[\w-]{10,}$/.test(p) ? p : null));
    if (ids.some((x) => !x)) return tt("err.drive");
    return parts.some((p) => /\/d\//.test(p)) ? { fileIds: ids } : { folderIds: ids };
  }
  if (type === "slack") {
    const ids = parts.map((p) => /(?:^|\/)(C[A-Z0-9]{6,})/.exec(p)?.[1] ?? null);
    if (ids.some((x) => !x)) return tt("err.slack");
    return { channelIds: ids, label: tt("slackLabel", { count: ids.length }) };
  }
  if (type === "github") {
    if (parts.length === 1 && /^[A-Za-z0-9-]+$/.test(parts[0]!)) return { org: parts[0] };
    const repos = parts.map((p) => /github\.com\/([^/\s]+\/[^/\s#?]+)/.exec(p)?.[1] ?? (/^[\w.-]+\/[\w.-]+$/.test(p) ? p : null));
    if (repos.some((x) => !x)) return tt("err.github");
    return { repos };
  }
  if (type === "confluence") return parts.length ? { spaceKeys: parts } : tt("err.confluence");
  if (type === "jira") return parts.every((p) => /^[A-Z][A-Z0-9_]*$/.test(p)) && parts.length ? { projectKeys: parts } : tt("err.jira");
  if (type === "linear") return parts.length ? { teamIds: parts } : tt("err.linear");
  if (type === "web") {
    if (!parts.every((p) => /^https:\/\//.test(p))) return tt("err.web");
    return parts.length === 1 && /sitemap.*\.xml$/.test(parts[0]!) ? { sitemapUrl: parts[0] } : { urls: parts };
  }
  if (type === "notion") {
    const id = /([0-9a-f]{32})(?:\?|$)/i.exec(value.replace(/-/g, ""))?.[1];
    if (!id) return tt("err.notion");
    return { rootPageId: id };
  }
  return {};
}
const fileToBase64 = (f: File, readError: string) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, ""));
  r.onerror = () => rej(new Error(readError));
  r.readAsDataURL(f);
});

/** One line per rejected file; "too many files" once. */
function rejectionMessages(rejected: Rejected[], tAdd: Translator): string[] {
  const key = { type: "rejectType", size: "tooBig", empty: "rejectEmpty" } as const;
  const out = rejected.flatMap((r) => (r.reason === "count" ? [] : [tAdd(key[r.reason], { name: r.name })]));
  if (rejected.some((r) => r.reason === "count")) out.push(tAdd("rejectCount"));
  return out;
}

type UploadOutcome = { done: File[]; failed: { file: File; message: string } | null };
/**
 * Uploads files to a Space one at a time (keeps the 60/min upload limit safe). Never throws: it stops at the first failure and
 * returns what got through, so a retry only sends the rest. `onUploaded` runs whenever at least one file went through.
 */
function useSpaceUpload(space: Space, onUploaded: () => unknown) {
  const t = useT("app.work.spaces.add");
  const { client, toast } = useWork();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const upload = useCallback(async (files: File[]): Promise<UploadOutcome> => {
    const done: File[] = [];
    let failed: UploadOutcome["failed"] = null;
    setProgress({ done: 0, total: files.length });
    for (const f of files) {
      try {
        await client.work.uploadFile(space.id, { name: f.name, mime: f.type || undefined, contentBase64: await fileToBase64(f, t("readError")) });
        done.push(f);
        setProgress({ done: done.length, total: files.length });
      } catch (e) { failed = { file: f, message: errorMessage(e) }; break; }
    }
    setProgress(null);
    if (done.length) void onUploaded();
    if (failed) toast(t("partial", { done: done.length, total: files.length, name: failed.file.name, error: failed.message }), "error");
    else toast(files.length === 1 ? t("uploadedOne", { name: files[0]!.name }) : t("uploadedMany", { count: files.length }), "success");
    return { done, failed };
  }, [client, space.id, onUploaded, toast, t]);
  return { upload, progress };
}

/** The upload pane: a dashed drop well with "Choose files", the chosen files (each removable) and per-file problems. */
function UploadPicker({ files, rejected, error, busy, onPick, onRemove }: {
  files: File[]; rejected: Rejected[]; error: string | null; busy: boolean; onPick: (files: File[]) => void; onRemove: (f: File) => void;
}) {
  const t = useT("app.work.spaces.add");
  return (
    <DropZone onFiles={(f) => { if (!busy) onPick(f); }} title={t("dropTitle")} hint={t("filesHelp")} className="space-y-3">
      <div className="wk-drop" data-testid="upload-drop">
        <span className="tile tile-lg"><Glyph name="upload" /></span>
        <p className="font-medium">{t("dropWell")}</p>
        <p className="field-help !mt-0 max-w-sm">{t("filesHelp")}</p>
        {/* sr-only, not display:none: keyboard, screen readers and WebKit's label → picker all need the real input. */}
        <input id="src-files" type="file" multiple accept={UPLOAD_ACCEPT} className="peer sr-only" disabled={busy}
          onChange={(e) => { onPick([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <label htmlFor="src-files" className="btn btn-secondary btn-sm mt-1 cursor-pointer peer-focus-visible:shadow-[var(--focus-ring)]">
          <Glyph name="plus" />{t("chooseFiles")}
        </label>
      </div>
      {files.length > 0 && (
        <ul className="group" data-testid="upload-list" aria-label={t("files")}>
          {files.map((f) => (
            <li key={fileKey(f)} className="flex items-center gap-3 px-4 py-2.5" data-testid="upload-file">
              <span className="tile"><Glyph name="doc" /></span>
              <span className="min-w-0 flex-1">
                <span className="group-title block truncate">{f.name}</span>
                <span className="block text-xs text-muted">{formatBytes(f.size)}</span>
              </span>
              <button type="button" className="icon-btn" aria-label={t("removeFile", { name: f.name })} title={t("removeFile", { name: f.name })} disabled={busy} onClick={() => onRemove(f)}>
                <Glyph name="x" className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {rejectionMessages(rejected, t).map((m) => <p key={m} className="field-help text-danger-text">{m}</p>)}
      {error && <p className="field-help text-danger-text" role="alert">{error}</p>}
    </DropZone>
  );
}

function AddSourceDialog({ open, initialType, space, upload, onClose, onAdded }: {
  open: boolean; initialType: SourceProvider | null; space: Space; upload: (files: File[]) => Promise<UploadOutcome>; onClose: () => void; onAdded: () => void;
}) {
  const t = useT("app.work.spaces.add");
  const common = useT("app.common");
  const { client, toast } = useWork();
  // The shared live list: it flips to connected by itself when the sign-in started below lands.
  const conns = useConnections();
  const connectFlow = useConnectFlow();
  const [type, setType] = useState<SourceProvider | null>(null);
  const [value, setValue] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [rejected, setRejected] = useState<Rejected[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Switching type (a tile, Back, opening) starts clean: no stale value, files or error from another form. */
  const choose = (next: SourceProvider | null) => { setType(next); setValue(""); setFiles([]); setRejected([]); setError(null); };
  useEffect(() => { if (open) choose(initialType); }, [open, initialType]);
  const pick = (incoming: File[]) => {
    const r = addUploads(files, incoming);
    setFiles(r.files); setRejected(r.rejected); setError(null);
  };
  const removeFile = (f: File) => { setFiles((xs) => xs.filter((x) => x !== f)); setRejected([]); setError(null); };
  const def = SOURCE_TYPES.find((x) => x.id === type);
  const conn = def?.connection ? conns.list?.find((c) => c.id === def.connection) : null;
  const needsConnect = !!def?.connection && conn?.state !== "connected";
  // Placeholders are example ids and URLs, not prose; labels live in app.work.spaces.add.field.<id>.
  const FIELDS: Partial<Record<SourceProvider, string>> = {
    slack: "C0123ABCD, C0456EFGH", drive: "https://drive.google.com/drive/folders/…", notion: "https://www.notion.so/acme/Handbook-…", github: "acme/robot-os, acme/docs",
    confluence: "ENG, OPS", jira: "PLAT, ENG", linear: "ENG", web: "https://acme.example/docs",
  };
  const field = type && FIELDS[type] !== undefined ? { label: t(`field.${type}`), placeholder: FIELDS[type]! } : { label: t("field.other"), placeholder: "" };
  async function sendFiles() {
    if (!files.length || busy) return;
    setBusy(true); setError(null); setRejected([]);
    try {
      const { done, failed } = await upload(files);
      if (!failed) { onClose(); return; }
      // Keep only what didn't go through (the failed file first), so Upload again never duplicates.
      setFiles(files.filter((f) => !done.includes(f)));
      setError(failed.message);
    } finally { setBusy(false); }
  }
  async function add() {
    if (!type || type === "upload") return;
    setBusy(true); setError(null);
    try {
      if (!value.trim()) { setError(t("fillIn", { label: field.label })); return; }
      const config = sourceConfig(type, value.trim(), t);
      if (typeof config === "string") { setError(config); return; }
      await client.work.addSource(space.id, { provider: type, connectionRef: def!.connection ? `user:${def!.connection}` : null, config });
      toast(t("added"), "success");
      onAdded();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  const submit = () => void (type === "upload" ? sendFiles() : add());
  return (
    <>
    <Modal open={open} onClose={onClose} size="lg" title={type ? (type === "upload" ? t("uploadFiles") : t("addProvider", { name: PROVIDER[type]!.label })) : t("addSource")} description={t("description", { space: space.name })}
      footer={type ? <>
        <button type="button" className="btn btn-ghost" onClick={() => choose(null)} disabled={busy}>{common("back")}</button>
        {type === "upload"
          ? <Btn kind="primary" icon="upload" busy={busy} onClick={submit} disabled={!files.length}>{files.length ? t("uploadCount", { count: files.length }) : t("upload")}</Btn>
          : <Btn kind="primary" busy={busy} onClick={submit} disabled={needsConnect}>{t("addSourceButton")}</Btn>}
      </> : undefined}>
      {!type ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="source-types">
          {SOURCE_TYPES.map((st) => (
            <li key={st.id}>
              <button type="button" className="wk-choice h-full w-full" onClick={() => choose(st.id)} disabled={st.soon} aria-disabled={st.soon}>
                <span className="tile"><Glyph name={PROVIDER[st.id]!.glyph} /></span>
                <span className="text-sm font-medium">{PROVIDER[st.id]!.label}</span>
                <span className="text-xs text-muted">{t(`hint.${st.id}`)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : type === "upload" ? (
        <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <UploadPicker files={files} rejected={rejected} error={error} busy={busy} onPick={pick} onRemove={removeFile} />
        </form>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {!def?.connection ? <p className="banner mb-4"><Glyph name="info" />{t("webNotice")}</p> : conns.list === null ? <div className="skel h-12" /> : needsConnect ? (
            <div className="banner mb-4" data-testid="connect-first">
              <Glyph name="link" />
              <span className="flex-1">{t("connectFirst", { name: PROVIDER[type]!.label })}
                {conn
                  ? <Btn kind="secondary" size="sm" className="mt-2" busy={connectFlow.busy === conn.id || conn.state === "connecting"} onClick={() => void connectFlow.connect(conn)}>{t("connectNow", { name: PROVIDER[type]!.label })}</Btn>
                  : <Link href="/app/connections" className="btn btn-secondary btn-sm mt-2 flex w-fit" target="_blank">{t("openConnections")}<Glyph name="external" /></Link>}</span>
            </div>
          ) : <p className="banner wk-banner-ok mb-4"><Glyph name="check" />{conn!.account ? t("usingConnectionAccount", { name: conn!.name, account: conn!.account }) : t("usingConnection", { name: conn!.name })}</p>}
          <Field label={field.label} htmlFor="src-value" error={error}>
            <input id="src-value" className="input" value={value} onChange={(e) => { setValue(e.target.value); setError(null); }} placeholder={field.placeholder} autoFocus aria-invalid={!!error} />
          </Field>
        </form>
      )}
    </Modal>
    {connectFlow.dialogs}
    </>
  );
}
