"use client";
/**
 * The saved code of a learned skill (an agent-made tool, `skill_tool`; docs/SKILLS-REGISTRY.md section 6): its review
 * state, what it can reach, why the review decided as it did, and the code itself on demand. Shown on the skill page of
 * What Vixi knows. Revoking is the page's own Delete; Lock stops Vixi from changing it.
 */
import { useId, useState } from "react";
import type { SkillTool } from "@hermes/client";
import { useLocale, useT } from "../i18n/provider";
import { cx } from "../ui";
import { formatDay } from "./billing-banner";
import { Icon } from "./icons";

const STATE: Record<SkillTool["review"]["verdict"], { badge: string; icon: "check-circle" | "clock" | "alert" | "x-circle"; key: string }> = {
  approved: { badge: "badge-success", icon: "check-circle", key: "approved" },
  pending: { badge: "badge-warn", icon: "clock", key: "pending" },
  changed: { badge: "badge-danger", icon: "alert", key: "changed" },
  rejected: { badge: "badge-danger", icon: "x-circle", key: "rejected" },
};

export function SkillToolCard({ tool }: { tool: SkillTool }) {
  const t = useT("app.knows.skills.tool");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const codeId = useId();
  const st = STATE[tool.review.verdict] ?? STATE.changed;
  const when = tool.review.at ? formatDay(new Date(tool.review.at * 1000).toISOString(), locale) : "";
  return (
    <section className="kn-toolcard" data-testid="skill-tool" aria-labelledby={`${codeId}-h`}>
      <h3 id={`${codeId}-h`} className="section-title">{t("title")}</h3>
      <div className="card kn-toolcard-body">
        <div className="kn-toolcard-row">
          <span className={cx("badge", st.badge)} data-testid="skill-tool-state"><Icon name={st.icon} className="size-3.5" />{t(st.key)}</span>
          {tool.version && <span className="kn-toolcard-ver" dir="ltr">{t("version", { version: tool.version })}</span>}
        </div>
        <p className="group-detail kn-toolcard-status" dir="auto">
          {tool.review.verdict === "approved"
            ? (when ? t("approvedDetail", { date: when }) : t("approvedDetailNoDate"))
            : t(`${st.key}Detail`)}
        </p>
        <dl className="kn-toolcard-facts">
          <dt>{t("reach")}</dt>
          <dd data-testid="skill-tool-permissions">
            <ul className="kn-toolcard-perms">
              {tool.permissions.map((p) => <li key={p} dir="ltr"><Icon name={/: none$/.test(p) ? "lock" : "globe"} className="size-3.5" />{p}</li>)}
              <li><Icon name="shield" className="size-3.5" />{t("never")}</li>
            </ul>
          </dd>
          {tool.review.reasons.length > 0 && (<>
            <dt>{t("why")}</dt>
            <dd><ul className="kn-toolcard-reasons">{tool.review.reasons.slice(0, 4).map((r) => <li key={r} dir="auto">{r}</li>)}</ul></dd>
          </>)}
        </dl>
        <button
          type="button" className="btn btn-ghost btn-sm kn-toolcard-toggle" aria-expanded={open} aria-controls={codeId}
          onClick={() => setOpen((v) => !v)} data-testid="skill-tool-code-toggle"
        >
          <Icon name="code" className="size-4" />{open ? t("hideCode") : t("showCode")}
          <Icon name="chevron-down" className={cx("size-4 kn-toolcard-chev", open && "is-open")} />
        </button>
        {open && (
          <pre id={codeId} className="kn-code kn-toolcard-code vx-fade" dir="ltr" tabIndex={0} data-testid="skill-tool-code"><code>{tool.code || t("noCode")}</code></pre>
        )}
      </div>
      <p className="field-help">{t("revokeHint")}</p>
    </section>
  );
}
