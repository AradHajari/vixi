// Study-mode state for a chat: the student's pick, the class / assignment policy (which can lock it) and the
// study set it is about, turned into `metadata.edu` for HermesClient.chat (contract §4).
import { TUTOR_MODES, type ClassPolicy, type TutorMode } from "@hermes/protocol";
import { useEffect, useMemo, useState } from "react";
import { edu } from "./api";
import { chatMetadata, chipState } from "./studyMode";

export function useStudyMode(p: { setId?: string; classId?: string; assignmentId?: string; mode?: string }) {
  const initial = (TUTOR_MODES as readonly string[]).includes(p.mode ?? "") ? (p.mode as TutorMode) : null; // no default mode: Vixi picks one itself unless a teacher policy or a link sets it
  const [mode, setMode] = useState<TutorMode | null>(initial);
  const [policy, setPolicy] = useState<Pick<ClassPolicy, "tutorMode"> | null>(null);
  const [context, setContext] = useState<string | null>(null);
  const [classId, setClassId] = useState<string | undefined>(p.classId);
  // A set card's "Turn into" chip makes the chat about that set (fix spec edu-agent-cards D2); the route's set otherwise.
  const [chosenSet, setStudySet] = useState<string | undefined>(undefined);
  const setId = chosenSet ?? p.setId;
  useEffect(() => {
    let live = true;
    if (setId) edu.set(setId).then((s) => { if (live) setContext(`About ${s.title}`); }, () => undefined);
    (async () => {
      const a = p.assignmentId ? await edu.assignment(p.assignmentId).catch(() => null) : null;
      const cid = p.classId ?? a?.classId;
      if (!cid) return;
      const c = await edu.class(cid).catch(() => null);
      if (!live || !c) return;
      setClassId(cid);
      setContext((cur) => cur ?? (a ? `${a.title} · ${c.name}` : c.name));
      const merged = { ...c.policy, ...(a?.policy ?? {}) };
      setPolicy({ tutorMode: merged.tutorMode ?? "student_choice" });
    })();
    return () => { live = false; };
  }, [setId, p.classId, p.assignmentId]);
  const state = useMemo(() => chipState(mode, policy), [mode, policy]);
  const metadata = useMemo(() => chatMetadata(state, { setId, classId, assignmentId: p.assignmentId }), [state, setId, classId, p.assignmentId]);
  return { state, setMode, metadata, context, setStudySet };
}
