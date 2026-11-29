"use client";
// The chat's devices (devices-live contract §A/§C/§E1): paired computers, which are connected to this chat, the default.
// Before the chat exists the picks are kept here (preselected: this desktop's own computer) and applied by the chat page
// right after createSession (applyPending), like the model and approval picks.
// The computers and their online state come from the one device store (use-devices.ts); this hook only owns the chat's
// selection. Changes to it run one at a time per chat, and after a failure the server is read again: an optimistic
// switch never stays in a state the server does not have.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HermesApiError, type ComputerNode, type Origin, type Session, type SessionDevices } from "@hermes/client";
import { EMPTY_SELECTION, makeDefault, orderedSelection, pickableComputers, sessionDeviceRefs, toggleDevice, type DeviceRef, type DeviceSelection } from "../../../lib/devices-ui";
import { errorMessage } from "../../../lib/hermes";
import { useApp } from "../app-root";
import { useDevices } from "../use-devices";

function fromServer(s: SessionDevices): DeviceSelection {
  const connected = s.devices.filter((d) => d.state === "connected").sort((a, b) => a.addedAt - b.addedAt).map((d) => d.deviceId);
  return { connected, defaultId: s.defaultDeviceId && connected.includes(s.defaultDeviceId) ? s.defaultDeviceId : connected[0] ?? null };
}
function fromRow(row: Pick<Session, "devices" | "origin"> | undefined): DeviceSelection {
  const refs = row ? sessionDeviceRefs(row).filter((d) => d.state !== "disconnected") : [];
  return { connected: refs.map((d) => d.id), defaultId: refs.find((d) => d.isDefault)?.id ?? refs[0]?.id ?? null };
}
const noRoute = (e: unknown) => e instanceof HermesApiError && (e.status === 404 || e.status === 405);

export interface SessionDevicesApi {
  /** Paired computers (null while loading, or while they cannot be read at all: never "none" by mistake). */
  computers: ComputerNode[] | null;
  /** The computers could not be loaded (the list above is null or the paired fallback): the menu offers Try again. */
  failed: boolean;
  selection: DeviceSelection;
  /** Connected devices, default first, with live names / OS / online from the device store. */
  connected: DeviceRef[];
  /** The device id whose change is being sent (null = none). While set, every switch of this chat is disabled. */
  busy: string | null;
  connect: (id: string) => void;
  disconnect: (id: string) => void;
  setDefault: (id: string) => void;
  /** New chat: send the picks made before it existed. */
  applyPending: (sessionId: string) => Promise<void>;
  reload: () => void;
  /** When a device was last online (epoch ms), for "Last seen …" on an offline row; null = unknown. */
  lastSeen: (id: string) => number | null;
}

/** `origin`: where a new chat would run on this shell (this desktop's computer), once known. */
export function useSessionDevices(sessionId: string | null, row: Pick<Session, "devices" | "origin"> | undefined, origin: Origin | null): SessionDevicesApi {
  const { client, toast, devices: store } = useApp();
  const dev = useDevices();
  const computers = useMemo(() => (dev.computers ? pickableComputers(dev.computers) : null), [dev.computers]);
  const [server, setServer] = useState<{ id: string; sel: DeviceSelection } | null>(null);
  const [pending, setPending] = useState<DeviceSelection>(EMPTY_SELECTION);
  const touched = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  /** One change at a time per chat: each waits for the one before it (two quick taps can never cross on the server). */
  const queue = useRef<{ sid: string | null; tail: Promise<void>; waiting: number; sel: DeviceSelection | null }>({ sid: null, tail: Promise.resolve(), waiting: 0, sel: null });
  const sidRef = useRef(sessionId);
  sidRef.current = sessionId;

  // The chat's own devices (sidecar). An instance without the route keeps what the session row says.
  const loadServer = useCallback(async (sid: string) => {
    try {
      const s = await client.sessionDevices(sid);
      if (sidRef.current === sid) setServer({ id: sid, sel: fromServer(s) });
    } catch (e) {
      // No such route (an older instance): the row's own devices are the truth, so drop any optimistic state.
      if (noRoute(e) && sidRef.current === sid) setServer((cur) => (cur?.id === sid ? null : cur));
    }
  }, [client]);
  // Reloaded when the row's devices change (session.activity from another device connected or disconnected one).
  const rowKey = (row?.devices ?? []).map((d) => `${d.id}:${d.state}:${d.isDefault ? 1 : 0}`).join(",");
  useEffect(() => { if (sessionId) void loadServer(sessionId); }, [sessionId, loadServer, rowKey]);

  // New chat: this desktop's computer, unless the user already picked. `origin` settles late (the computers list has to
  // load), so it is applied whenever it changes while the user has not touched the menu.
  useEffect(() => { if (!sessionId) { touched.current = false; setPending(EMPTY_SELECTION); } }, [sessionId]);
  const originId = origin?.kind === "node" ? origin.deviceId : null;
  useEffect(() => {
    if (sessionId || touched.current) return;
    setPending(originId ? { connected: [originId], defaultId: originId } : EMPTY_SELECTION);
  }, [sessionId, originId]);

  const rowSel = useMemo(() => fromRow(row), [row]);
  const selection: DeviceSelection = !sessionId ? pending : server?.id === sessionId ? server.sel : rowSel;
  const selRef = useRef(selection);
  selRef.current = selection;

  const change = useCallback((id: string, next: (sel: DeviceSelection) => DeviceSelection, call: (sid: string) => Promise<SessionDevices>) => {
    const sid = sidRef.current;
    if (!sid) { touched.current = true; setPending((p) => next(p)); return; }
    const q = queue.current;
    if (q.sid !== sid) { q.sid = sid; q.tail = Promise.resolve(); q.waiting = 0; q.sel = null; }
    q.waiting++;
    q.tail = q.tail.then(async () => {
      if (sidRef.current !== sid) { if (--q.waiting <= 0) { q.waiting = 0; q.sel = null; setBusy(null); } return; } // the chat was left while this waited its turn
      // The optimistic state builds on the result of the change before it (`q.sel`), not on what was on screen at the tap.
      const optimistic = next(q.sel ?? selRef.current);
      q.sel = optimistic;
      setServer({ id: sid, sel: optimistic });
      setBusy(id);
      try {
        const s = await call(sid);
        q.sel = fromServer(s);
        if (sidRef.current === sid) setServer({ id: sid, sel: q.sel });
      } catch (e) {
        toast(errorMessage(e), "error");
        // Whatever the server holds now is the truth (the call may have half-applied, or another device changed it).
        q.sel = null;
        if (sidRef.current === sid) { setServer((cur) => (cur?.id === sid ? null : cur)); await loadServer(sid); }
      } finally {
        if (--q.waiting <= 0) { q.waiting = 0; q.sel = null; setBusy(null); }
      }
    });
  }, [toast, loadServer]);

  const connect = useCallback((id: string) => change(id, (s) => toggleDevice(s, id, true), (sid) => client.connectSessionDevice(sid, id)), [change, client]);
  const disconnect = useCallback((id: string) => change(id, (s) => toggleDevice(s, id, false), (sid) => client.disconnectSessionDevice(sid, id)), [change, client]);
  const setDefault = useCallback((id: string) => change(id, (s) => makeDefault(s, id), (sid) => client.connectSessionDevice(sid, id, { default: true })), [change, client]);

  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const applyPending = useCallback(async (sid: string) => {
    const sel = pendingRef.current;
    const ids = orderedSelection(sel);
    if (!ids.length) return;
    setServer({ id: sid, sel });
    try {
      let last: SessionDevices | null = null;
      for (const id of ids) last = await client.connectSessionDevice(sid, id, id === sel.defaultId ? { default: true } : {});
      if (last) setServer({ id: sid, sel: fromServer(last) });
    } catch (e) {
      // The picks did not (all) land: stop showing them as connected, then show what the server really has. An older
      // instance has no device routes at all: the origin still says where the chat runs, and that is not an error.
      setServer((cur) => (cur?.id === sid ? null : cur));
      if (!noRoute(e)) { toast(errorMessage(e), "error"); await loadServer(sid); }
    }
  }, [client, toast, loadServer]);

  const connected = useMemo<DeviceRef[]>(() => {
    const byId = new Map((computers ?? []).map((c) => [c.id, c]));
    const rowRefs = new Map((row ? sessionDeviceRefs(row) : []).map((d) => [d.id, d]));
    return orderedSelection(selection).map((id) => {
      const c = byId.get(id), r = rowRefs.get(id);
      return { id, name: c?.name ?? r?.name ?? "Computer", os: c?.os ?? r?.os ?? "", online: c?.online ?? store.online(id) ?? r?.online, state: "connected", isDefault: id === selection.defaultId };
    });
  }, [computers, row, selection, store]);

  const reload = useCallback(() => { void store.refresh().catch(() => undefined); if (sidRef.current) void loadServer(sidRef.current); }, [store, loadServer]);
  const lastSeen = useCallback((id: string) => store.lastSeen(id), [store]);
  return { computers, failed: !!dev.error && dev.source !== "live", selection, connected, busy, connect, disconnect, setDefault, applyPending, reload, lastSeen };
}
