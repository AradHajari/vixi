"use client";
// Admin › Groups: nested groups, create/rename/delete, members.
import { useMemo, useState } from "react";
import type { OrgGroup, OrgMember } from "@hermes/client";
import { Modal } from "../../ui";
import { Glyph } from "../glyphs";
import { Avatar, Btn, Drawer, EmptyState, ErrorState, Field, LoadingRows, Pill, Section, useAction, useLoad } from "../kit";
import { useT } from "../../i18n/provider";
import { useWork } from "../org";

export function GroupsSection() {
  const t = useT("app.work.admin.groups");
  const c = useT("app.common");
  const { client, can, toast } = useWork();
  const manage = can("members.manage");
  const state = useLoad(async () => {
    const [groups, members] = await Promise.all([client.work.groups(), client.work.members()]);
    return { groups, members: members.filter((m) => m.status !== "suspended") };
  }, [client]);
  const [edit, setEdit] = useState<{ mode: "new" | "rename"; group?: OrgGroup } | null>(null);
  const [del, setDel] = useState<OrgGroup | null>(null);
  const [people, setPeople] = useState<OrgGroup | null>(null);
  const { busy, run } = useAction();
  const d = state.data;
  // Parents first, children right under them.
  const ordered = useMemo(() => {
    if (!d) return [];
    const out: Array<{ g: OrgGroup; depth: number }> = [];
    const walk = (parent: string | null, depth: number) => d.groups.filter((g) => g.parentId === parent).sort((a, b) => a.name.localeCompare(b.name)).forEach((g) => { out.push({ g, depth }); walk(g.id, depth + 1); });
    walk(null, 0);
    for (const g of d.groups) if (!out.some((o) => o.g.id === g.id)) out.push({ g, depth: 0 });
    return out;
  }, [d]);

  return (
    <>
      <Section title={t("title")} sub={d ? t("groupCount", { count: d.groups.length }) : undefined} action={manage && <Btn kind="primary" icon="plus" onClick={() => setEdit({ mode: "new" })}>{t("new")}</Btn>}>
        {state.error && !d ? <ErrorState error={state.error} onRetry={state.reload} /> : !d ? <LoadingRows n={5} /> : ordered.length === 0 ? (
          <EmptyState icon="group" title={t("empty.title")} action={manage && <Btn kind="primary" icon="plus" onClick={() => setEdit({ mode: "new" })}>{t("new")}</Btn>}>{t("empty.body")}</EmptyState>
        ) : (
          <ul className="group">
            {ordered.map(({ g, depth }) => {
              const parent = d.groups.find((x) => x.id === g.parentId);
              return (
                <li key={g.id} className="group-row flex-wrap" data-testid="group-row">
                  <span className="flex min-w-0 flex-1 basis-[200px] items-center gap-3" style={{ paddingInlineStart: depth * 20 }}>
                    <span className="tile"><Glyph name="group" /></span>
                    <span className="min-w-0">
                      <span className="group-title block truncate">{g.name}</span>
                      <span className="group-detail block">{t("memberCount", { count: g.memberIds.length })}{parent ? ` · ${t("inside", { name: parent.name })}` : ""}{g.externalId ? ` · ${t("scim")}` : ""}</span>
                    </span>
                  </span>
                  <span className="flex -space-x-1.5" aria-hidden>{g.memberIds.slice(0, 4).map((id) => { const m = d.members.find((x) => x.userId === id); return m ? <Avatar key={id} name={m.name} size="sm" /> : null; })}</span>
                  {manage && (
                    <span className="flex gap-1">
                      <Btn kind="ghost" size="sm" onClick={() => setPeople(g)}>{t("members")}</Btn>
                      <Btn kind="ghost" size="sm" onClick={() => setEdit({ mode: "rename", group: g })}>{t("rename")}</Btn>
                      <Btn kind="ghost" size="sm" aria-label={t("deleteLabel", { name: g.name })} onClick={() => setDel(g)}><Glyph name="trash" className="size-4" /></Btn>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <GroupDialog key={edit?.group?.id ?? edit?.mode ?? "none"} edit={edit} groups={d?.groups ?? []} onClose={() => setEdit(null)} onDone={state.reload} />

      <Modal open={!!del} onClose={() => setDel(null)} size="sm" title={t("delete.title", { name: del?.name ?? "" })} description={t("delete.description")}
        footer={<>
          <Btn kind="ghost" onClick={() => setDel(null)}>{c("cancel")}</Btn>
          <Btn kind="danger" busy={busy === "del"} onClick={() => del && run("del", async () => { await client.work.deleteGroup(del.id); toast(t("delete.done"), "success"); setDel(null); await state.reload(); }, (m) => toast(m, "error"))}>{t("delete.confirm")}</Btn>
        </>} />

      <MembersDrawer group={people} members={d?.members ?? []} onClose={() => setPeople(null)} onDone={state.reload} />
    </>
  );
}

function GroupDialog({ edit, groups, onClose, onDone }: { edit: { mode: "new" | "rename"; group?: OrgGroup } | null; groups: OrgGroup[]; onClose: () => void; onDone: () => Promise<void> }) {
  const t = useT("app.work.admin.groups");
  const c = useT("app.common");
  const { client, toast } = useWork();
  const [name, setName] = useState(edit?.group?.name ?? "");
  const [parentId, setParentId] = useState<string>(edit?.group?.parentId ?? "");
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useAction();
  const save = () => {
    if (!name.trim()) { setError(t("dialog.nameRequired")); return; }
    void run("save", async () => {
      if (edit?.mode === "rename" && edit.group) await client.work.updateGroup(edit.group.id, { name: name.trim(), parentId: parentId || null });
      else await client.work.createGroup({ name: name.trim(), parentId: parentId || null });
      toast(edit?.mode === "rename" ? t("dialog.saved") : t("dialog.created"), "success");
      onClose();
      await onDone();
    }, (m) => setError(m));
  };
  return (
    <Modal open={!!edit} onClose={onClose} size="sm" title={edit?.mode === "rename" ? t("dialog.editTitle") : t("new")}
      footer={<><Btn kind="ghost" onClick={onClose}>{c("cancel")}</Btn><Btn kind="primary" busy={busy === "save"} onClick={save}>{edit?.mode === "rename" ? c("save") : t("dialog.create")}</Btn></>}>
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label={t("dialog.name")} htmlFor="grp-name" error={error}>
          <input id="grp-name" className="input" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!error} autoFocus />
        </Field>
        <Field label={t("dialog.parent")} htmlFor="grp-parent">
          <select id="grp-parent" className="select" value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">{t("dialog.noParent")}</option>
            {groups.filter((g) => g.id !== edit?.group?.id).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </Field>
      </form>
    </Modal>
  );
}

function MembersDrawer({ group, members, onClose, onDone }: { group: OrgGroup | null; members: OrgMember[]; onClose: () => void; onDone: () => Promise<void> }) {
  const t = useT("app.work.admin.groups");
  const c = useT("app.common");
  const { client, toast } = useWork();
  const [sel, setSel] = useState<string[] | null>(null);
  const [q, setQ] = useState("");
  const { busy, run } = useAction();
  const chosen = sel ?? group?.memberIds ?? [];
  const list = members.filter((m) => !q || m.name.toLowerCase().includes(q.toLowerCase()) || m.email.toLowerCase().includes(q.toLowerCase()));
  const close = () => { setSel(null); setQ(""); onClose(); };
  return (
    <Drawer open={!!group} onClose={close} title={t("drawer.title", { name: group?.name ?? "" })} sub={t("drawer.selected", { count: chosen.length })} testid="group-drawer"
      footer={<><Btn kind="ghost" onClick={close}>{c("cancel")}</Btn><Btn kind="primary" busy={busy === "save"} onClick={() => group && run("save", async () => { await client.work.setGroupMembers(group.id, chosen); toast(t("drawer.saved"), "success"); close(); await onDone(); }, (m) => toast(m, "error"))}>{t("drawer.save")}</Btn></>}>
      <label className="block"><span className="sr-only">{t("drawer.search")}</span><input className="input" type="search" placeholder={t("drawer.search")} value={q} onChange={(e) => setQ(e.target.value)} /></label>
      <ul className="mt-3 space-y-0.5">
        {list.map((m) => (
          <li key={m.userId}>
            <label className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 hover:bg-[var(--hover)]">
              <input type="checkbox" className="size-4" checked={chosen.includes(m.userId)} onChange={(e) => setSel(e.target.checked ? [...chosen, m.userId] : chosen.filter((x) => x !== m.userId))} />
              <Avatar name={m.name} size="sm" agent={m.kind === "agent"} />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{m.name}</span><span className="block truncate text-xs text-muted">{m.email}</span></span>
              {m.kind === "agent" && <Pill tone="accent">{t("drawer.ai")}</Pill>}
            </label>
          </li>
        ))}
      </ul>
    </Drawer>
  );
}
