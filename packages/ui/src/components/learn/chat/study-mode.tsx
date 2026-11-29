"use client";
// Study context for a chat (education contract §4). There is no mode chip in the composer: Vixi picks Explain / Socratic /
// Cram itself (when the student asks, or from what it remembers). A mode is sent as metadata.edu only when a teacher's class
// or assignment policy fixes it or a deep link ("Turn into…", teacher hand-offs) names one.
import { useCallback, useEffect, useState } from "react";
import type { TutorMode } from "@hermes/protocol";
import { useT } from "../../i18n/provider";
import { useEdu } from "../ui/hooks";
import { DEFAULT_CONTEXT, chatMetadata, policyLock, readContext, storageKey, type EduChatContext } from "./logic";

export interface StudyLock { mode: TutorMode; reason: string }

const load = (sid: string | null): EduChatContext | null => {
  try { return readContext(localStorage.getItem(storageKey(sid))); } catch { return null; }
};
const save = (sid: string | null, ctx: EduChatContext) => {
  try { localStorage.setItem(storageKey(sid), JSON.stringify(ctx)); } catch { /* private mode */ }
};

/** The chat's study context: mode chip value, set/class/assignment from "Turn into…" links, and any teacher lock. */
export function useEduChat(sessionId: string | null) {
  const t = useT("app.learn.chat.lock");
  const edu = useEdu();
  const [ctx, setCtx] = useState<EduChatContext>(() => load(sessionId) ?? DEFAULT_CONTEXT);
  const [lock, setLock] = useState<StudyLock | null>(null);
  useEffect(() => { setCtx(load(sessionId) ?? DEFAULT_CONTEXT); }, [sessionId]);

  useEffect(() => {
    let live = true;
    setLock(null);
    if (!ctx.classId && !ctx.assignmentId) return;
    void (async () => {
      try {
        const a = ctx.assignmentId ? await edu.assignment(ctx.assignmentId).catch(() => null) : null;
        const classId = ctx.classId ?? a?.classId;
        const c = classId ? await edu.class(classId).catch(() => null) : null;
        const m = policyLock(c?.policy, a?.policy);
        if (live && m) {
          const mode = t(`modes.${m}`);
          setLock({ mode: m, reason: a ? t("reasonAssignment", { mode, title: a.title }) : c ? t("reasonClass", { mode, name: c.name }) : t("reasonThisClass", { mode }) });
        }
      } catch { /* no lock when policies can't be read */ }
    })();
    return () => { live = false; };
  }, [edu, t, ctx.classId, ctx.assignmentId]);

  const update = useCallback((patch: Partial<EduChatContext>) => {
    setCtx((c) => { const n = { ...c, ...patch }; save(sessionId, n); return n; });
  }, [sessionId]);
  /** A new chat got its session id: keep the context it was started with. */
  const adopt = useCallback((sid: string) => save(sid, ctx), [ctx]);
  const metadata = useCallback(() => chatMetadata(ctx, lock?.mode ?? null), [ctx, lock]);
  return { ctx, lock, update, adopt, metadata, mode: lock?.mode ?? ctx.mode };
}
