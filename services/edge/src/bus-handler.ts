// Redis pub/sub bus dispatch for revocations, runner fencing, refresh signals, and user events.
import { ClientFrame, type InstanceState } from "@hermes/protocol";
import {
  INSTANCE_REFRESH_CHANNEL,
  PREFIX,
  REVOCATIONS_CHANNEL,
  RUNNER_PREFIX,
  type EdgeState,
} from "./state.ts";

export function attachBusHandlers(state: EdgeState) {
  const { bus, log, tunnels, held, revoke, runnerGen, recheckTunnels, setPresence, failHeld, broadcastRaw } = state;

  bus.onMessage((channel, message) => {
    if (channel === REVOCATIONS_CHANNEL) {
      const m = /^revoke:(.+)$/.exec(message.trim());
      if (m) revoke(m[1]!);
      const r = /^runner:([^:]+):(\d+)$/.exec(message.trim());
      if (r) runnerGen(r[1]!, Number(r[2]));
      const k = /^tunnels:(.+)$/.exec(message.trim());
      if (k && tunnels.has(k[1]!)) void recheckTunnels([k[1]!]);
      return;
    }
    if (channel === INSTANCE_REFRESH_CHANNEL) {
      const m = /^(work|settings):(.+)$/.exec(message.trim());
      if (m) tunnels.get(m[2]!)?.send({ t: "refresh", what: m[1] as "work" | "settings" });
      return;
    }
    if (!channel.startsWith(`${PREFIX}:user:`)) return;
    const userId = channel.slice(`${PREFIX}:user:`.length);
    let frame: ClientFrame;
    try {
      const r = ClientFrame.safeParse(JSON.parse(message));
      if (!r.success) throw new Error("invalid");
      frame = r.data;
    } catch {
      log("warn", "bad_bus_message", { channel });
      return;
    }
    if (frame.ch === "presence" && frame.kind === "instance" && frame.body && typeof frame.body === "object") {
      let s = frame.body as InstanceState;
      const t = tunnels.get(userId);
      // A computer's runner tunnel is not the container: a late container-sleep notice must not close it.
      if (t && !t.instanceId.startsWith(RUNNER_PREFIX) && (s.status === "draining" || s.status === "asleep")) {
        log("info", "tunnel_close_sleeping", { userId, status: s.status });
        t.close(4002, "sleeping");
      } else if (t && s.status !== "running") {
        s = { ...s, status: "running" };
      }
      setPresence(userId, s);
      if (!tunnels.has(userId) && held.has(userId) && s.queue) {
        failHeld(userId, "capacity", s.queue?.etaSec ?? undefined);
      }
      return;
    }
    // Forward validated raw JSON directly without redundant JSON.stringify on fan-out (BE-18).
    broadcastRaw(userId, message);
  });

  void bus.subscribe(INSTANCE_REFRESH_CHANNEL).catch((e: Error) => log("error", "subscribe_refresh_failed", { err: e.message }));
  void bus.subscribe(REVOCATIONS_CHANNEL).catch((e: Error) => log("error", "subscribe_revocations_failed", { err: e.message }));
}
