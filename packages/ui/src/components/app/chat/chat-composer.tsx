"use client";
// ChatComposer: the composer aimed at whoever the chat on screen is (Vixi or one helper) — extracted from chat.tsx (FE-006).
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n/provider";
import { useApp } from "../app-root";
import { lazyPart } from "../../lazy-part";
import { Composer, type ComposerHandle, type ComposerProps } from "./composer";
import { useSwarm } from "./swarm/context";
import { parseMemberKey, ROOT_KEY } from "@hermes/client";
import { goalTitle, helperLoadState } from "../../../lib/swarm-ui";
import type { TeamTreeHandle } from "./team/team-tree";

const PinnedAsks = lazyPart(async () => (await import("./team/pinned-asks")).PinnedAsks);
const TeamDock = lazyPart(async () => (await import("./team/team-summary")).TeamDock);

export type ChatComposerProps = ComposerProps & {
  /** A finished helper (409) or a failed steer: offered as "Send to Vixi instead" with the text that did not go out. */
  onSendToMain?: (text: string) => void;
};

export const ChatComposer = forwardRef<ComposerHandle, ChatComposerProps>(function ChatComposer({ onSendToMain, ...props }, ref) {
  const { tree, focus, actions, state } = useSwarm();
  const { toast } = useApp();
  const ts = useT("app.chat.swarm");
  const inner = useRef<ComposerHandle>(null);
  const node = focus.focus !== ROOT_KEY ? tree.nodes[focus.focus] : undefined;
  const key = focus.focus !== ROOT_KEY ? parseMemberKey(focus.focus) : null;
  const active = !!node && (node.status === "running" || node.status === "queued" || node.status === "waiting");
  const stopped = node?.status === "stopped" || node?.status === "interrupted";
  const known = !node && key ? state.runs[key.runId]?.members[key.memberId]?.goal : undefined;
  const knownName = known ? goalTitle(known) || known : "";
  const loading = !node && focus.focus !== ROOT_KEY && helperLoadState(key, key ? state.runs[key.runId] : undefined) === "loading";
  const target = useMemo(() => (focus.focus === ROOT_KEY ? null
    : node ? { key: node.key, name: node.name, active, finished: !active, stopped: !active && stopped }
    : loading ? { key: focus.focus, name: knownName, active: false, finished: false, loading: true }
    : { key: focus.focus, name: knownName, active: false, finished: true, unavailable: true }), [focus.focus, node, active, stopped, knownName, loading]);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 2600);
    return () => clearTimeout(t);
  }, [note]);
  useEffect(() => setNote(null), [focus.focus]);
  const { onSend: sendRoot, onStop: stopRoot } = props;
  const onSend = useCallback<ComposerProps["onSend"]>((text, files, opts) => {
    if (focus.focus === ROOT_KEY) { sendRoot(text, files, opts); return; }
    if (!key || !actions) return;
    void actions.steerHelper(key.runId, key.memberId, text).then((r) => {
      if (r.ok) { setNote(r.delivered === false ? ts("team.deliveredLater") : ts("team.delivered")); return; }
      if (r.finished) toast(ts(stopped ? "team.stopped" : "team.finished"), "info", onSendToMain ? { action: { label: ts("team.sendToMain"), onClick: () => onSendToMain(text) } } : undefined);
      else if (!inner.current?.getText().trim()) inner.current?.setText(text);
    });
  }, [focus.focus, key, actions, sendRoot, toast, ts, onSendToMain, stopped]);
  const onStop = useCallback(() => {
    if (focus.focus === ROOT_KEY) stopRoot();
    else if (key && actions) void actions.stopMember(key.runId, key.memberId);
  }, [focus.focus, key, actions, stopRoot]);
  const helperMode = focus.focus !== ROOT_KEY;
  const helperRef = useRef(helperMode);
  helperRef.current = helperMode;
  const stash = useRef<string | null>(null);
  useImperativeHandle(ref, () => ({
    focus: () => inner.current?.focus(),
    setText: (t: string) => { if (helperRef.current) stash.current = t; else inner.current?.setText(t); },
    getText: () => (helperRef.current ? stash.current ?? "" : inner.current?.getText() ?? ""),
    addFiles: (f: File[]) => inner.current?.addFiles(f),
    park: (text, state, sid) => inner.current?.park(text, state, sid),
  }), []);
  useEffect(() => {
    if (helperMode || stash.current === null) return;
    inner.current?.setText(stash.current);
    stash.current = null;
  }, [helperMode]);
  const dock = useRef<TeamTreeHandle>(null);
  const focusComposer = useCallback(() => inner.current?.focus(), []);
  const onArrowDown = useCallback(() => dock.current?.focusCurrent() ?? false, []);
  const above = helperMode ? <PinnedAsks exclude={focus.focus} /> : props.above;
  const sid = props.sessionId;
  const below = useMemo(() => (
    <TeamDock key={sid ?? "new"} tree={tree} current={focus.focus} onOpen={focus.open} onExitUp={focusComposer} onEscape={focusComposer} ref={dock} />
  ), [sid, tree, focus.focus, focus.open, focusComposer]);
  return (
    <Composer
      ref={inner} {...props} above={above} onSend={onSend} onStop={onStop} target={target} note={note}
      onBack={focus.up} onExit={focus.close} below={below} onArrowDown={onArrowDown}
    />
  );
});
