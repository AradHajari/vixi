"use client";
import { useMemo, useState } from "react";
import type { SkillLeaf, SkillNode } from "@hermes/client";
import { errorMessage } from "../../../lib/hermes";
import { useLocale, useT } from "../../i18n/provider";
import { Empty, ErrorBox, Modal, Spinner, cx } from "../../ui";
import { useApp } from "../app-root";
import { Icon } from "../icons";
import { SearchField, Section, SkillsSkeleton } from "../knowledge-tree";
import { allPaths, daysSince, findNode, skillSections } from "../knowledge-tree-logic";
import { Markdown } from "../markdown";
import { SkillToolCard } from "../skill-tool-card";
import { LoadGate, useLoad } from "./load";
import { PathPicker } from "./memory-modals";

export type UsedSkill = SkillNode & { usage_count?: number; last_used?: string };

/* ------------------------------------------------------------------ skills */

/** "Used 12 times · 3 days ago", "Not used yet", or null when the instance does not report usage. */
function useUsageText() {
  const t = useT("app.knows.skills");
  const locale = useLocale();
  return (n: UsedSkill): string | null => {
    if (typeof n.usage_count !== "number") return null;
    if (n.usage_count <= 0) return t("neverUsed");
    const days = daysSince(n.last_used);
    if (days === null) return t("used", { count: n.usage_count });
    let when: string;
    try { when = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-days, "day"); } catch { when = n.last_used ?? ""; }
    return t("usedWhen", { count: n.usage_count, when });
  };
}

export function SkillsSection() {
  const t = useT("app.knows.skills");
  const k = useT("app.knows");
  const { client } = useApp();
  const sk = useLoad(() => client.skillsTree());
  const [selected, setSelected] = useState<string | null>(null);
  const [learnedOnly, setLearnedOnly] = useState(false);
  const [q, setQ] = useState("");
  const usage = useUsageText();
  const full = sk.data?.tree ?? [];
  const node = findNode(full, selected);
  const branches = useMemo(() => allPaths(full).filter((p) => findNode(full, p)?.kind === "branch"), [full]);
  const sections = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const keep = (n: SkillNode) => (!learnedOnly || n.learned) && (!needle || `${n.name} ${n.description} ${n.path}`.toLowerCase().includes(needle));
    return skillSections(full).map((s) => ({ ...s, leaves: s.leaves.filter((l) => keep(l.node)) })).filter((s) => s.leaves.length);
  }, [full, learnedOnly, q]);
  const filtered = learnedOnly || !!q.trim();

  if (selected && node?.kind === "leaf") {
    return (
      <div data-testid="knows-skills" className="vx-rise" key={selected}>
        <button type="button" onClick={() => setSelected(null)} className="btn btn-ghost btn-sm kn-back" data-testid="kt-back">
          <Icon name="chevron-left" className="size-4 rtl:-scale-x-100" />{k("back")}
        </button>
        <SkillLeafView
          key={node.path} path={node.path} usage={usage(node)} branches={branches} onChanged={() => void sk.reload(true)}
          onGone={() => { setSelected(null); void sk.reload(true); }} onMoved={(p) => { setSelected(p); void sk.reload(true); }}
        />
      </div>
    );
  }

  return (
    <div data-testid="knows-skills">
      <div className="kn-bar">
        <SearchField id="skills-search" value={q} onChange={setQ} label={t("search")} placeholder={t("search")} clearLabel={k("clearSearch")} testId="skills-search" />
        <button type="button" className="chip chip-filter" aria-pressed={learnedOnly} onClick={() => setLearnedOnly((v) => !v)} data-testid="skills-learned-filter">
          {t("learnedFilter")}{sk.data && sk.data.learned > 0 && <span className="kn-chip-count">{sk.data.learned}</span>}
        </button>
      </div>
      <LoadGate load={sk} skeleton={<SkillsSkeleton label={k("loading")} />}>
        {sections.length === 0 ? (
          filtered ? (
            <Empty icon={<Icon name={q.trim() ? "search" : "sparkle"} />} title={q.trim() ? k("noMatch", { q: q.trim() }) : t("noneLearnedTitle")} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => { setQ(""); setLearnedOnly(false); }}>{t("showAll")}</button>}>
              {q.trim() ? t("empty") : t("noneLearned")}
            </Empty>
          ) : <Empty icon={<Icon name="sparkle" />} title={t("emptyTitle")}>{t("emptyBody")}</Empty>
        ) : (
          <div data-testid="skills-tree" key={`${learnedOnly}`} className="vx-fade">
            {sections.map((s) => (
              <section key={s.path} aria-label={s.name || k("tabs.skills")}>
                {s.name && <h2 dir="auto" className="section-title">{s.name}</h2>}
                <div className="kn-skills">
                  {s.leaves.map(({ node: n, crumb }) => {
                    const used = usage(n);
                    return (
                      <button key={n.path} type="button" className="card kn-skill" data-path={n.path} data-testid="skill-card" onClick={() => setSelected(n.path)}>
                        <span className="kn-skill-top">
                          <span dir="auto" className="group-title kn-skill-name">{n.name}</span>
                          {n.locked && <LockedMark />}
                          {n.learned && <span className="badge badge-accent" title={t("learned")}>{t("learnedShort")}</span>}
                        </span>
                        {n.description && <span dir="auto" className="group-detail kn-skill-desc">{n.description}</span>}
                        {(used || crumb) && <span className="kn-skill-use">{crumb && <bdi>{crumb}</bdi>}{crumb && used ? " · " : ""}{used}</span>}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </LoadGate>
    </div>
  );
}

/** The lock badge of a leaf the user locked (the agent cannot change it). */
function LockedMark() {
  const t = useT("app.knows.skills");
  return (
    <span className="kn-lock" title={t("locked")} data-testid="skill-locked-mark">
      <Icon name="lock" className="size-3.5" />
      <span className="sr-only">{t("locked")}</span>
    </span>
  );
}

function SkillLeafView({ path, usage, branches, onChanged, onGone, onMoved }: {
  path: string; usage: string | null; branches: string[]; onChanged: () => void; onGone: () => void; onMoved: (p: string) => void;
}) {
  const t = useT("app.knows.skills");
  const k = useT("app.knows");
  const common = useT("app.common");
  const { client, toast } = useApp();
  const leafLoad = useLoad(() => client.skillLeaf(path).then((r) => r.leaf));
  const leaf = leafLoad.data;
  const [draft, setDraft] = useState<{ name: string; description: string; body: string } | null>(null);
  const [op, setOp] = useState<"move" | "delete" | "revert" | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (fn: () => Promise<unknown>, ok: string, after?: (r: unknown) => void) => {
    setBusy(true);
    try { const r = await fn(); toast(ok, "success"); after?.(r); return true; }
    catch (e) { toast(errorMessage(e), "error"); return false; }
    finally { setBusy(false); }
  };
  const setLeaf = (r: unknown) => { const l = (r as { leaf?: SkillLeaf }).leaf; if (l) leafLoad.setData(l); onChanged(); };

  return (
    <LoadGate load={leafLoad} skeleton={<SkillsSkeleton label={k("loading")} />}>
      {leaf && (
        <article className="kn-leaf" data-testid="skill-leaf">
          <header className="kn-leaf-head">
            <div className="kn-leaf-title">
              <p dir="ltr" className="kn-leaf-path">{leaf.path}</p>
              <h2 dir="auto">{leaf.name}</h2>
              <div className="kn-meta">
                {leaf.learned && <span className="badge badge-accent" data-testid="skill-learned">{t("learned")}</span>}
                {leaf.edited && <span className="badge">{t("edited")}</span>}
                {!leaf.learned && <span className="badge">{t("shipped")}</span>}
                {leaf.locked && <span className="badge" data-testid="skill-locked"><Icon name="lock" />{t("locked")}</span>}
                {usage && <span>{usage}</span>}
              </div>
            </div>
            {!leaf.learned && leaf.locked && !draft && (
              <div className="kn-leaf-actions">
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} data-testid="skill-unlock" onClick={() => void act(() => client.lockSkillLeaf(leaf.path, false), t("unlockedToast"), setLeaf)}>{t("unlock")}</button>
              </div>
            )}
            {leaf.learned && !draft && (
              <div className="kn-leaf-actions">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDraft({ name: leaf.name, description: leaf.description, body: leaf.body })} data-testid="skill-edit"><Icon name="edit" className="size-4" />{common("edit")}</button>
                <button
                  type="button" className="btn btn-ghost btn-sm" disabled={busy} aria-pressed={!!leaf.locked} title={leaf.locked ? undefined : t("lockHint")}
                  data-testid={leaf.locked ? "skill-unlock" : "skill-lock"}
                  onClick={() => void act(() => client.lockSkillLeaf(leaf.path, !leaf.locked), leaf.locked ? t("unlockedToast") : t("lockedToast"), setLeaf)}
                ><Icon name="lock" className="size-4" />{leaf.locked ? t("unlock") : t("lock")}</button>
                {!leaf.edited && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOp("move")} data-testid="skill-move">{t("move")}</button>}
                {leaf.edited && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOp("revert")} data-testid="skill-revert">{t("revert")}</button>}
                {!leaf.edited && <button type="button" className="btn btn-ghost btn-sm kn-danger" onClick={() => setOp("delete")} data-testid="skill-delete">{common("delete")}</button>}
              </div>
            )}
          </header>

          {draft ? (
            <form className="kn-form vx-fade" onSubmit={async (e) => {
              e.preventDefault();
              const patch: { name?: string; description?: string; body?: string } = {};
              if (draft.name.trim() && draft.name.trim() !== leaf.name) patch.name = draft.name.trim();
              if (draft.description !== leaf.description) patch.description = draft.description.trim();
              if (draft.body !== leaf.body) patch.body = draft.body;
              if (!Object.keys(patch).length) { setDraft(null); return; }
              if (await act(() => client.updateSkillLeaf(leaf.path, patch), common("saved"), setLeaf)) setDraft(null);
            }}>
              <div>
                <label htmlFor="skill-name" className="label">{t("name")}</label>
                <input id="skill-name" dir="auto" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </div>
              <div>
                <label htmlFor="skill-desc" className="label">{t("descriptionLabel")}</label>
                <textarea id="skill-desc" dir="auto" className="textarea" rows={2} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
              </div>
              <div>
                <label htmlFor="skill-body" className="label">{t("body")}</label>
                <textarea id="skill-body" dir="auto" className="textarea kn-code" rows={14} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} data-testid="skill-body-input" />
              </div>
              <div className="kn-edit-bar">
                <button type="submit" className="btn btn-primary" disabled={busy} data-testid="skill-save">{busy && <Spinner />}{common("save")}</button>
                <button type="button" className="btn btn-ghost" onClick={() => setDraft(null)}>{common("cancel")}</button>
              </div>
            </form>
          ) : (
            <div className="vx-fade">
              {leaf.description && <p dir="auto" className="page-lead kn-leaf-lead">{leaf.description}</p>}
              {leaf.tools.length > 0 && (
                <>
                  <h3 className="section-title">{t("tools")}</h3>
                  <div className="kn-tools">{leaf.tools.map((tool) => <code key={tool} className="badge">{tool}</code>)}</div>
                </>
              )}
              <h3 className="section-title">{t("instructions")}</h3>
              <div className="card kn-leaf-body" data-testid="skill-body">
                {leaf.body.trim() ? <div dir="auto"><Markdown text={leaf.body} cards={false} /></div> : <p className="group-detail">{t("noBody")}</p>}
              </div>
              {leaf.tool && <SkillToolCard tool={leaf.tool} />}
              {leaf.locked && <p className="field-help" data-testid="skill-locked-note">{t("lockedNote")}</p>}
              {!leaf.learned && <p className="field-help">{t("readOnly")}</p>}
            </div>
          )}

          <PathPicker
            open={op === "move"} onClose={() => setOp(null)} title={t("moveTitle", { name: leaf.name })} description={t("moveHint")}
            options={branches.map((b) => `${b}/${leaf.path.split("/").pop()}`).filter((p) => p !== leaf.path)} allowNew initial={leaf.path}
            onPick={async (to) => { if (to === leaf.path) { setOp(null); return; } if (await act(() => client.moveSkillLeaf(leaf.path, to), t("moved", { path: to }))) { setOp(null); onMoved(to); } }}
          />
          <Modal
            open={op === "delete" || op === "revert"} size="sm" onClose={() => !busy && setOp(null)}
            title={op === "revert" ? t("revertTitle", { name: leaf.name }) : t("deleteTitle", { name: leaf.name })}
            description={op === "revert" ? t("revertBody") : t("deleteBody")}
            footer={<>
              <button type="button" className="btn btn-ghost" onClick={() => setOp(null)} disabled={busy}>{common("cancel")}</button>
              {op === "revert" ? (
                <button type="button" className="btn btn-danger" disabled={busy} data-testid="skill-revert-confirm" onClick={async () => { if (await act(() => client.revertSkillLeaf(leaf.path), t("reverted"), setLeaf)) setOp(null); }}>{busy && <Spinner />}{t("revert")}</button>
              ) : (
                <button type="button" className="btn btn-danger" disabled={busy} data-testid="skill-delete-confirm" onClick={async () => { if (await act(() => client.deleteSkillLeaf(leaf.path), t("deleted"))) { setOp(null); onGone(); } }}>{busy && <Spinner />}{common("delete")}</button>
              )}
            </>}
          />
        </article>
      )}
    </LoadGate>
  );
}
